<?php

declare(strict_types=1);

namespace Yuzu\Store;

use Yuzu\Ai\Budget;
use Yuzu\Ai\CallContext;
use Yuzu\Providers\Result;

/** All reads and writes Yuzu needs, on top of Database. */
final class Store
{
    public function __construct(private readonly Database $db)
    {
    }

    public function db(): Database
    {
        return $this->db;
    }

    // ---- Conversations and messages ---------------------------------------

    /** @return array<string, mixed>|null */
    public function conversation(string $token): ?array
    {
        if (!preg_match('/^[a-f0-9]{32}$/', $token)) {
            return null;
        }
        return $this->db->one('SELECT * FROM {conversations} WHERE token = ?', [$token]);
    }

    /** @return array<string, mixed> */
    public function createConversation(?string $ipHash, ?string $page, ?string $lang): array
    {
        $now = Database::now();
        $row = [
            'token' => bin2hex(random_bytes(16)),
            'ip_hash' => $ipHash,
            'start_page' => $page,
            'lang' => $lang,
            'message_count' => 0,
            'created_at' => $now,
            'last_message_at' => $now,
        ];
        $row['id'] = $this->db->insert('conversations', $row);
        return $row;
    }

    /**
     * The last $limit messages of a conversation, oldest first.
     *
     * @return list<array{role: string, content: string}>
     */
    public function history(int $conversationId, int $limit): array
    {
        if ($limit <= 0) {
            return [];
        }
        $rows = $this->db->all(
            'SELECT role, content FROM {messages} WHERE conversation_id = ? ORDER BY id DESC LIMIT ' . (int) $limit,
            [$conversationId]
        );
        return array_reverse($rows);
    }

    /** @param array<string, mixed> $meta page, ip_hash, provider, model, links_json, no_info */
    public function addMessage(int $conversationId, string $role, string $content, array $meta = []): int
    {
        $now = Database::now();
        $id = $this->db->insert('messages', [
            'conversation_id' => $conversationId,
            'role' => $role,
            'content' => $content,
            'page' => $meta['page'] ?? null,
            'ip_hash' => $meta['ip_hash'] ?? null,
            'provider' => $meta['provider'] ?? null,
            'model' => isset($meta['model']) ? mb_substr((string) $meta['model'], 0, 120) : null,
            'links_json' => $meta['links_json'] ?? null,
            'no_info' => (int) ($meta['no_info'] ?? 0),
            'created_at' => $now,
        ]);
        $this->db->run(
            'UPDATE {conversations} SET last_message_at = ?, message_count = message_count + ? WHERE id = ?',
            [$now, $role === 'user' ? 1 : 0, $conversationId]
        );
        return $id;
    }

    /** Remove a message that got no answer, and undo its count. */
    public function removeMessage(int $conversationId, int $messageId): void
    {
        $role = $this->db->value('SELECT role FROM {messages} WHERE id = ? AND conversation_id = ?', [$messageId, $conversationId]);
        if ($role === null || $role === false) {
            return;
        }
        $this->db->run('DELETE FROM {messages} WHERE id = ?', [$messageId]);
        if ($role === 'user') {
            $this->db->run('UPDATE {conversations} SET message_count = message_count - 1 WHERE id = ? AND message_count > 0', [$conversationId]);
        }
    }

    /** Stores feedback only if the message is an assistant reply in this conversation. */
    public function feedback(int $conversationId, int $messageId, int $value): bool
    {
        $owned = $this->db->value(
            "SELECT id FROM {messages} WHERE id = ? AND conversation_id = ? AND role = 'assistant'",
            [$messageId, $conversationId]
        );
        if (!$owned) {
            return false;
        }
        $this->db->replace('feedback', ['message_id' => $messageId, 'value' => $value > 0 ? 1 : -1, 'created_at' => Database::now()]);
        return true;
    }

    /** Marks the conversation as consented (privacy.require_consent). */
    public function setConsent(int $conversationId): void
    {
        $this->db->run('UPDATE {conversations} SET consent_at = ? WHERE id = ?', [Database::now(), $conversationId]);
    }

    /**
     * The conversation's short reference ("YZ-4K7Q"), created on first use. Codes use letters and
     * digits that can't be mistaken for each other; a collision is retried.
     */
    public function conversationRef(int $conversationId): string
    {
        $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        for ($try = 0; $try < 20; $try++) {
            $current = $this->db->value('SELECT ref FROM {conversations} WHERE id = ?', [$conversationId]);
            if (is_string($current) && $current !== '') {
                return $current;
            }
            $bytes = random_bytes(4);
            $code = 'YZ-';
            for ($i = 0; $i < 4; $i++) {
                $code .= $alphabet[ord($bytes[$i]) % 32];
            }
            if ($this->db->value('SELECT 1 FROM {conversations} WHERE ref = ?', [$code])) {
                continue;
            }
            try {
                $this->db->run('UPDATE {conversations} SET ref = ? WHERE id = ? AND ref IS NULL', [$code, $conversationId]);
            } catch (\PDOException | DatabaseException) {
                continue; // taken in the meantime (unique index)
            }
        }
        throw new \RuntimeException('Yuzu: could not create a conversation reference');
    }

    /** "yz-4k7q", "YZ4K7Q" or "4K7Q" as "YZ-4K7Q", or null when it can't be a ref. */
    public static function normaliseRef(string $q): ?string
    {
        $q = strtoupper((string) preg_replace('/[\s\-]+/', '', trim($q)));
        // Only a 6-character "YZxxxx" carries the prefix: a bare code may itself start with YZ.
        if (strlen($q) === 6 && str_starts_with($q, 'YZ')) {
            $q = substr($q, 2);
        }
        return preg_match('/^[A-HJ-NP-Z2-9]{4}$/', $q) ? 'YZ-' . $q : null;
    }

    /** @return array<string, mixed>|null */
    public function conversationByRef(string $ref): ?array
    {
        $ref = self::normaliseRef($ref);
        return $ref === null ? null : $this->db->one(self::conversationSelect() . ' WHERE c.ref = ?', [$ref]);
    }

    /**
     * Counts one hit of $name in a fixed window (rate limits for endpoints without their own table).
     * Returns the count including this hit.
     *
     * Atomic: the counter is raised by one UPDATE in the database, so parallel requests can't all
     * read the same old count and pass a limit together. The window starts at the first hit; an
     * expired counter is removed first and starts again at 0. The count read back may include
     * other requests' hits made in the meantime, which only makes a limit stricter.
     */
    public function hit(string $name, int $windowSeconds): int
    {
        $name = mb_substr($name, 0, 190);
        $now = time();
        $this->db->run('DELETE FROM {state} WHERE name = ? AND expires_at <= ?', [$name, $now]);
        $this->db->insertIgnore('state', ['name' => $name, 'value' => '0', 'expires_at' => $now + max(1, $windowSeconds)]);
        $this->db->run('UPDATE {state} SET value = value + 1 WHERE name = ? AND expires_at > ?', [$name, $now]);
        return (int) ($this->state($name) ?? 1);
    }

    /** Takes back one hit of $name (a request that was counted but not served), keeping its window. */
    public function unhit(string $name): void
    {
        $this->db->run('UPDATE {state} SET value = value - 1 WHERE name = ? AND expires_at > ? AND value + 0 > 0', [mb_substr($name, 0, 190), time()]);
    }

    /** Current count of $name in its window, without counting a hit. */
    public function hits(string $name): int
    {
        return (int) ($this->state($name) ?? 0);
    }

    // ---- AI usage ----------------------------------------------------------

    public function logUsage(Result $r, string $purpose, bool $fallback, ?CallContext $ctx = null): void
    {
        $this->db->insert('ai_usage', [
            'provider' => mb_substr($r->provider, 0, 40),
            'model' => mb_substr($r->model, 0, 120),
            'purpose' => $purpose,
            'status' => $r->status,
            'http_status' => $r->httpStatus,
            'input_tokens' => $r->inputTokens,
            'output_tokens' => $r->outputTokens,
            'total_tokens' => $r->totalTokens,
            'latency_ms' => $r->latencyMs,
            'fallback_used' => (int) $fallback,
            'error' => $r->error !== null ? mb_substr($r->error, 0, 255) : null,
            'created_at' => Database::now(),
            'conversation_id' => $ctx?->conversationId,
            'billing' => $r->billing === 'paid' ? 'paid' : 'free',
            'cost_micros' => max(0, $r->costMicros),
            'tokens_estimated' => (int) $r->tokensEstimated,
        ]);
    }

    public function successfulCallsSince(string $provider, string $model, string $since): int
    {
        return (int) $this->db->value(
            "SELECT COUNT(*) FROM {ai_usage} WHERE provider = ? AND model = ? AND status = 'ok' AND created_at >= ?",
            [$provider, $model, $since]
        );
    }

    // ---- Short-lived state (cooldowns) -------------------------------------

    public function setState(string $name, string $value, int $ttlSeconds): void
    {
        $this->db->replace('state', ['name' => mb_substr($name, 0, 190), 'value' => $value, 'expires_at' => time() + max(1, $ttlSeconds)]);
    }

    public function state(string $name): ?string
    {
        $v = $this->db->value('SELECT value FROM {state} WHERE name = ? AND expires_at > ?', [$name, time()]);
        return $v === null ? null : (string) $v;
    }

    public function stateExpiry(string $name): ?int
    {
        $v = $this->db->value('SELECT expires_at FROM {state} WHERE name = ? AND expires_at > ?', [$name, time()]);
        return $v === null ? null : (int) $v;
    }

    public function clearState(string $name): void
    {
        $this->db->run('DELETE FROM {state} WHERE name = ?', [$name]);
    }

    // ---- Settings -----------------------------------------------------------

    /** @return array<string, array{value: string, encrypted: bool}> */
    public function settings(): array
    {
        $out = [];
        try {
            // Shorter names first, so "limits" is applied before "limits.per_ip_hour"
            $rows = $this->db->all('SELECT name, value, encrypted FROM {settings} ORDER BY LENGTH(name), name');
        } catch (\PDOException | DatabaseException) {
            return []; // not installed yet
        }
        foreach ($rows as $row) {
            $out[(string) $row['name']] = ['value' => (string) $row['value'], 'encrypted' => (bool) $row['encrypted']];
        }
        return $out;
    }

    public function saveSetting(string $name, string $value, bool $encrypted = false): void
    {
        $this->db->replace('settings', ['name' => $name, 'value' => $value, 'encrypted' => (int) $encrypted, 'updated_at' => Database::now()]);
    }

    /** One stored setting's raw value, or null. */
    public function setting(string $name): ?string
    {
        $v = $this->db->value('SELECT value FROM {settings} WHERE name = ?', [$name]);
        return $v === null ? null : (string) $v;
    }

    public function deleteSetting(string $name): void
    {
        $this->db->run('DELETE FROM {settings} WHERE name = ?', [$name]);
    }

    // ---- Facts --------------------------------------------------------------

    /** @return list<array<string, mixed>> */
    public function activeFacts(): array
    {
        return $this->db->all('SELECT id, topic, fact, lang, url, always_include FROM {facts} WHERE active = 1 ORDER BY sort, id');
    }

    public function addFact(string $topic, string $fact, string $lang = 'en', ?string $url = null, bool $always = false, int $sort = 0): int
    {
        return $this->db->insert('facts', [
            'topic' => mb_substr($topic, 0, 190),
            'fact' => $fact,
            'lang' => $lang,
            'url' => $url,
            'always_include' => (int) $always,
            'active' => 1,
            'sort' => $sort,
            'updated_at' => Database::now(),
        ]);
    }

    /**
     * Facts for the admin panel, newest first.
     *
     * @return array{items: list<array<string, mixed>>, total: int}
     */
    public function facts(int $offset, int $limit, string $q = ''): array
    {
        $where = '';
        $params = [];
        if ($q !== '') {
            $where = " WHERE (topic LIKE ? ESCAPE '!' OR fact LIKE ? ESCAPE '!')";
            $params = [self::like($q), self::like($q)];
        }
        $total = (int) $this->db->value('SELECT COUNT(*) FROM {facts}' . $where, $params);
        $items = $this->db->all(
            'SELECT id, topic, fact, lang, url, always_include, active, updated_at FROM {facts}' . $where
            . ' ORDER BY id DESC LIMIT ' . max(1, $limit) . ' OFFSET ' . max(0, $offset),
            $params
        );
        return ['items' => $items, 'total' => $total];
    }

    /** @return array<string, mixed>|null */
    public function fact(int $id): ?array
    {
        return $this->db->one('SELECT id, topic, fact, lang, url, always_include, active, updated_at FROM {facts} WHERE id = ?', [$id]);
    }

    /** @param array{topic: string, fact: string, lang: string, url: ?string, always: bool, active: bool} $f */
    public function createFact(array $f): int
    {
        return $this->db->insert('facts', [
            'topic' => mb_substr($f['topic'], 0, 190),
            'fact' => $f['fact'],
            'lang' => $f['lang'],
            'url' => $f['url'],
            'always_include' => (int) $f['always'],
            'active' => (int) $f['active'],
            'sort' => 0,
            'updated_at' => Database::now(),
        ]);
    }

    /** @param array{topic?: string, fact?: string, lang?: string, url?: ?string, always?: bool, active?: bool} $f */
    public function updateFact(int $id, array $f): void
    {
        $map = ['topic' => 'topic', 'fact' => 'fact', 'lang' => 'lang', 'url' => 'url', 'always' => 'always_include', 'active' => 'active'];
        $sets = [];
        $params = [];
        foreach ($map as $key => $column) {
            if (array_key_exists($key, $f)) {
                $sets[] = $column . ' = ?';
                $params[] = is_bool($f[$key]) ? (int) $f[$key] : $f[$key];
            }
        }
        $sets[] = 'updated_at = ?';
        $params[] = Database::now();
        $params[] = $id;
        $this->db->run('UPDATE {facts} SET ' . implode(', ', $sets) . ' WHERE id = ?', $params);
    }

    public function deleteFact(int $id): bool
    {
        return $this->db->run('DELETE FROM {facts} WHERE id = ?', [$id])->rowCount() > 0;
    }

    public function countFacts(bool $activeOnly = true): int
    {
        return (int) $this->db->value('SELECT COUNT(*) FROM {facts}' . ($activeOnly ? ' WHERE active = 1' : ''));
    }

    // ---- Admin: conversations ----------------------------------------------

    /**
     * Conversations, most recent first. $filter: all, unanswered (an answer without
     * information) or down (a thumbs down). $q searches the messages.
     *
     * @return array{items: list<array<string, mixed>>, total: int}
     */
    public function conversations(int $offset, int $limit, string $q = '', string $filter = 'all'): array
    {
        $where = [];
        $params = [];
        if ($q !== '') {
            $where[] = "(c.ref = ? OR EXISTS (SELECT 1 FROM {messages} q WHERE q.conversation_id = c.id AND q.content LIKE ? ESCAPE '!'))";
            $params[] = self::normaliseRef($q) ?? '';
            $params[] = self::like($q);
        }
        if ($filter === 'unanswered') {
            $where[] = "EXISTS (SELECT 1 FROM {messages} n WHERE n.conversation_id = c.id AND n.role = 'assistant' AND n.no_info = 1)";
        } elseif ($filter === 'down') {
            $where[] = 'EXISTS (SELECT 1 FROM {feedback} f JOIN {messages} d ON d.id = f.message_id WHERE d.conversation_id = c.id AND f.value < 0)';
        }
        $sqlWhere = $where !== [] ? ' WHERE ' . implode(' AND ', $where) : '';
        $total = (int) $this->db->value('SELECT COUNT(*) FROM {conversations} c' . $sqlWhere, $params);
        $items = $this->db->all(
            self::conversationSelect() . $sqlWhere . ' ORDER BY c.last_message_at DESC, c.id DESC LIMIT ' . max(1, $limit) . ' OFFSET ' . max(0, $offset),
            $params
        );
        return ['items' => $items, 'total' => $total];
    }

    /** @return array<string, mixed>|null */
    public function conversationById(int $id): ?array
    {
        return $this->db->one(self::conversationSelect() . ' WHERE c.id = ?', [$id]);
    }

    /** @return list<array<string, mixed>> */
    public function conversationMessages(int $id): array
    {
        return $this->db->all(
            'SELECT m.id, m.role, m.content, m.created_at, m.page, m.provider, m.model, m.links_json, m.no_info, f.value AS feedback
             FROM {messages} m LEFT JOIN {feedback} f ON f.message_id = m.id
             WHERE m.conversation_id = ? ORDER BY m.id',
            [$id]
        );
    }

    /**
     * Ids of conversations whose messages contain the email address as a whole address (privacy
     * search): a LIKE prefilter, then a boundary check here, so "mad@gmail.com" does not match
     * "ahmad@gmail.com". @return list<int>
     */
    public function conversationIdsMentioningEmail(string $email, int $limit = 200): array
    {
        $email = trim($email);
        if ($email === '') {
            return [];
        }
        return $this->mentioning("content LIKE ? ESCAPE '!'", [self::like($email)], static fn (string $text) => self::mentionsEmail($text, $email), $limit);
    }

    /**
     * Ids of conversations whose messages contain the phone number, however it was typed
     * ("050 123 4567", "971501234567", "+971-50-…", Arabic digits): a LIKE prefilter on the last
     * 7 digits (in order, any formatting between), then each phone-like run is normalised to
     * E.164 and compared. @return list<int>
     */
    public function conversationIdsMentioningPhone(string $e164, int $limit = 200): array
    {
        $digits = (string) preg_replace('/\D/', '', $e164);
        if (strlen($digits) < 7) {
            return [];
        }
        $tail = str_split(substr($digits, -7));
        $where = [];
        $params = [];
        foreach (['0123456789', '٠١٢٣٤٥٦٧٨٩', '۰۱۲۳۴۵۶۷۸۹'] as $set) {
            $chars = mb_str_split($set);
            $where[] = 'content LIKE ?';
            $params[] = '%' . implode('%', array_map(static fn (string $d) => $chars[(int) $d], $tail)) . '%';
        }
        return $this->mentioning('(' . implode(' OR ', $where) . ')', $params, static fn (string $text) => self::mentionsPhone($text, $e164), $limit);
    }

    /** True when $text has $email as a whole address (case-insensitive, not part of a longer one). */
    public static function mentionsEmail(string $text, string $email): bool
    {
        $email = trim($email);
        if ($email === '') {
            return false;
        }
        $local = 'A-Za-z0-9.!#$%&\'*+\/=?^_`{|}~\-';
        return (bool) preg_match('/(?<![' . $local . '])' . preg_quote($email, '/') . '(?![A-Za-z0-9_\-]|\.[A-Za-z0-9])/iu', $text);
    }

    /** True when a phone-like run in $text normalises (Leads\Phone) to $e164. */
    public static function mentionsPhone(string $text, string $e164): bool
    {
        $d = '0-9\x{0660}-\x{0669}\x{06F0}-\x{06F9}';
        if (!preg_match_all('/(?<![' . $d . '+])[+\x{FF0B}]?[' . $d . '](?:[' . $d . '\s\x{00A0}\-.\/()]{0,30}[' . $d . '])?/u', $text, $runs)) {
            return false;
        }
        foreach ($runs[0] as $run) {
            // A run can hold several numbers ("0501234567 0521112222") or other digits next to one:
            // try each sequence of consecutive digit groups
            $groups = preg_split('/[^' . $d . '+\x{FF0B}]+/u', $run, -1, PREG_SPLIT_NO_EMPTY) ?: [];
            $n = count($groups);
            for ($i = 0; $i < $n; $i++) {
                $candidate = '';
                for ($j = $i; $j < $n && $j < $i + 8; $j++) {
                    $candidate .= $groups[$j];
                    if (\Yuzu\Leads\Phone::normalise($candidate) === $e164) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    /**
     * Distinct conversation ids, newest first, of messages that pass the SQL prefilter and $match.
     *
     * @param list<string> $params
     * @param callable(string): bool $match
     * @return list<int>
     */
    private function mentioning(string $where, array $params, callable $match, int $limit): array
    {
        $found = [];
        $rows = $this->db->all(
            'SELECT conversation_id, content FROM {messages} WHERE ' . $where . ' ORDER BY conversation_id DESC, id LIMIT 5000',
            $params
        );
        foreach ($rows as $row) {
            $cid = (int) $row['conversation_id'];
            if (!isset($found[$cid]) && $match((string) $row['content'])) {
                $found[$cid] = true;
                if (count($found) >= max(1, $limit)) {
                    break;
                }
            }
        }
        return array_keys($found);
    }

    public function deleteConversation(int $id): bool
    {
        // Messages and feedback go with it (ON DELETE CASCADE); deleted explicitly too in case foreign keys are off
        return (bool) $this->db->transaction(static function (Database $db) use ($id): bool {
            $db->run('DELETE FROM {feedback} WHERE message_id IN (SELECT id FROM {messages} WHERE conversation_id = ?)', [$id]);
            $db->run('DELETE FROM {messages} WHERE conversation_id = ?', [$id]);
            $db->run('UPDATE {leads} SET conversation_id = NULL WHERE conversation_id = ?', [$id]);
            return $db->run('DELETE FROM {conversations} WHERE id = ?', [$id])->rowCount() > 0;
        });
    }

    /**
     * Answers that had no information or got a thumbs down, newest first, with the question before them.
     *
     * @return list<array<string, mixed>>
     */
    public function unanswered(string $since, int $limit = 200): array
    {
        return $this->db->all(
            "SELECT m.id, m.conversation_id, m.content AS answer, m.created_at, m.no_info, f.value AS feedback,
                (SELECT u.content FROM {messages} u WHERE u.conversation_id = m.conversation_id AND u.role = 'user' AND u.id < m.id ORDER BY u.id DESC LIMIT 1) AS question,
                (SELECT u.page FROM {messages} u WHERE u.conversation_id = m.conversation_id AND u.role = 'user' AND u.id < m.id ORDER BY u.id DESC LIMIT 1) AS page
             FROM {messages} m LEFT JOIN {feedback} f ON f.message_id = m.id
             WHERE m.role = 'assistant' AND m.created_at >= ? AND (m.no_info = 1 OR f.value < 0)
             ORDER BY m.id DESC LIMIT " . max(1, $limit),
            [$since]
        );
    }

    /** @return array{conversations: int, messages: int, unanswered: int, thumbs_up: int, thumbs_down: int, chat_answers: int, chat_fallbacks: int} */
    public function activitySince(string $since): array
    {
        $fb = $this->db->one(
            'SELECT SUM(CASE WHEN f.value > 0 THEN 1 ELSE 0 END) AS up, SUM(CASE WHEN f.value < 0 THEN 1 ELSE 0 END) AS down
             FROM {feedback} f JOIN {messages} m ON m.id = f.message_id WHERE m.created_at >= ?',
            [$since]
        ) ?? [];
        $chat = $this->db->one(
            "SELECT COUNT(*) AS n, SUM(fallback_used) AS fb FROM {ai_usage} WHERE purpose = 'chat' AND status = 'ok' AND created_at >= ?",
            [$since]
        ) ?? [];
        return [
            'conversations' => (int) $this->db->value('SELECT COUNT(*) FROM {conversations} WHERE created_at >= ?', [$since]),
            'messages' => (int) $this->db->value("SELECT COUNT(*) FROM {messages} WHERE role = 'user' AND created_at >= ?", [$since]),
            'unanswered' => (int) $this->db->value("SELECT COUNT(*) FROM {messages} WHERE role = 'assistant' AND no_info = 1 AND created_at >= ?", [$since]),
            'thumbs_up' => (int) ($fb['up'] ?? 0),
            'thumbs_down' => (int) ($fb['down'] ?? 0),
            'chat_answers' => (int) ($chat['n'] ?? 0),
            'chat_fallbacks' => (int) ($chat['fb'] ?? 0),
            'leads' => (int) $this->db->value('SELECT COUNT(*) FROM {leads} WHERE created_at >= ?', [$since]),
        ];
    }

    /** True when a chat came from a page of the site since then (the widget is installed). */
    public function chatFromPageSince(string $since): bool
    {
        return (bool) $this->db->value("SELECT 1 FROM {messages} WHERE role = 'user' AND page IS NOT NULL AND page <> '' AND created_at >= ? LIMIT 1", [$since]);
    }

    // ---- Admin: usage -------------------------------------------------------

    /** @return list<array{date: string, calls: int, ok: int, tokens: int, cost_micros: int}> */
    public function usageByDay(string $since): array
    {
        $rows = $this->db->all(
            "SELECT SUBSTR(created_at, 1, 10) AS usage_day, COUNT(*) AS calls, SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok,
                SUM(COALESCE(total_tokens, 0)) AS tokens, SUM(cost_micros) AS cost
             FROM {ai_usage} WHERE created_at >= ? GROUP BY SUBSTR(created_at, 1, 10) ORDER BY usage_day",
            [$since]
        );
        return array_map(static fn (array $r) => [
            'date' => (string) $r['usage_day'],
            'calls' => (int) $r['calls'],
            'ok' => (int) $r['ok'],
            'tokens' => (int) $r['tokens'],
            'cost_micros' => (int) $r['cost'],
        ], $rows);
    }

    /**
     * One row per provider and model. `billing` is "paid" when any call in the period was paid
     * (a plan provider can change class); `estimated` counts calls whose cost used estimated tokens.
     *
     * @return list<array{provider: string, model: string, calls: int, ok: int, tokens: int, avg_latency_ms: int, fallbacks: int, cost_micros: int, billing: string, estimated: int}>
     */
    public function usageByProvider(string $since): array
    {
        $rows = $this->db->all(
            "SELECT provider, model, COUNT(*) AS calls, SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok,
                SUM(COALESCE(total_tokens, 0)) AS tokens, AVG(latency_ms) AS latency, SUM(fallback_used) AS fallbacks,
                SUM(cost_micros) AS cost, MAX(billing) AS billing, SUM(tokens_estimated) AS estimated
             FROM {ai_usage} WHERE created_at >= ? GROUP BY provider, model ORDER BY calls DESC, provider, model",
            [$since]
        );
        return array_map(static fn (array $r) => [
            'provider' => (string) $r['provider'],
            'model' => (string) $r['model'],
            'calls' => (int) $r['calls'],
            'ok' => (int) $r['ok'],
            'tokens' => (int) $r['tokens'],
            'avg_latency_ms' => (int) round((float) $r['latency']),
            'fallbacks' => (int) $r['fallbacks'],
            'cost_micros' => (int) $r['cost'],
            'billing' => $r['billing'] === 'paid' ? 'paid' : 'free',
            'estimated' => (int) $r['estimated'],
        ], $rows);
    }

    // ---- Admin: AI cost (spec/v0.2.md 3.8) ------------------------------------

    /** Cost per UTC day from the usage rows. @return list<array{date: string, cost_micros: int}> */
    public function costByDay(string $since): array
    {
        $rows = $this->db->all(
            'SELECT SUBSTR(created_at, 1, 10) AS usage_day, SUM(cost_micros) AS cost
             FROM {ai_usage} WHERE created_at >= ? GROUP BY SUBSTR(created_at, 1, 10) ORDER BY usage_day',
            [$since]
        );
        return array_map(static fn (array $r) => ['date' => (string) $r['usage_day'], 'cost_micros' => (int) $r['cost']], $rows);
    }

    /** @return list<array{provider: string, model: string, billing: string, cost_micros: int, estimated: int}> */
    public function costByProvider(string $since): array
    {
        $rows = $this->db->all(
            'SELECT provider, model, billing, SUM(cost_micros) AS cost, SUM(tokens_estimated) AS estimated
             FROM {ai_usage} WHERE created_at >= ? GROUP BY provider, model, billing ORDER BY cost DESC, provider, model, billing',
            [$since]
        );
        return array_map(static fn (array $r) => [
            'provider' => (string) $r['provider'],
            'model' => (string) $r['model'],
            'billing' => (string) $r['billing'],
            'cost_micros' => (int) $r['cost'],
            'estimated' => (int) $r['estimated'],
        ], $rows);
    }

    /**
     * Cost per conversation. `conversations` counts conversations with a chat call in the period;
     * `cost_micros` and `top` include every call attributed to a conversation (chat, translate,
     * summary). `first_question` and `started_at` are null for conversations deleted since.
     *
     * @return array{conversations: int, cost_micros: int, top: list<array{id: int, started_at: ?string, first_question: ?string, calls: int, cost_micros: int}>}
     */
    public function conversationCosts(string $since, int $limit = 10): array
    {
        $conversations = (int) $this->db->value(
            "SELECT COUNT(DISTINCT conversation_id) FROM {ai_usage} WHERE purpose = 'chat' AND conversation_id IS NOT NULL AND created_at >= ?",
            [$since]
        );
        $cost = (int) $this->db->value(
            'SELECT COALESCE(SUM(cost_micros), 0) FROM {ai_usage} WHERE conversation_id IS NOT NULL AND created_at >= ?',
            [$since]
        );
        $limit = max(1, min(100, $limit));
        $rows = $this->db->all(
            "SELECT u.conversation_id AS id, COUNT(*) AS calls, SUM(u.cost_micros) AS cost, c.created_at AS started_at,
                (SELECT m.content FROM {messages} m WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY m.id LIMIT 1) AS first_question
             FROM {ai_usage} u LEFT JOIN {conversations} c ON c.id = u.conversation_id
             WHERE u.conversation_id IS NOT NULL AND u.created_at >= ?
             GROUP BY u.conversation_id, c.id, c.created_at
             ORDER BY cost DESC, u.conversation_id DESC LIMIT " . $limit,
            [$since]
        );
        return [
            'conversations' => $conversations,
            'cost_micros' => $cost,
            'top' => array_map(static fn (array $r) => [
                'id' => (int) $r['id'],
                'started_at' => $r['started_at'] !== null ? (string) $r['started_at'] : null,
                'first_question' => $r['first_question'] !== null ? (string) $r['first_question'] : null,
                'calls' => (int) $r['calls'],
                'cost_micros' => (int) $r['cost'],
            ], $rows),
        ];
    }

    /**
     * The {ai_costs} rows of one UTC month ("YYYY-MM"), most expensive first.
     *
     * @return list<array{month: string, provider: string, model: string, calls: int, input_tokens: int, output_tokens: int, cost_micros: int, estimated_calls: int}>
     */
    public function monthCosts(string $month): array
    {
        if (preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $month) !== 1) {
            return [];
        }
        $rows = $this->db->all('SELECT * FROM {ai_costs} WHERE month = ? ORDER BY cost_micros DESC, provider, model', [$month]);
        return array_map(static fn (array $r) => [
            'month' => (string) $r['month'],
            'provider' => (string) $r['provider'],
            'model' => (string) $r['model'],
            'calls' => (int) $r['calls'],
            'input_tokens' => (int) $r['input_tokens'],
            'output_tokens' => (int) $r['output_tokens'],
            'cost_micros' => (int) $r['cost_micros'],
            'estimated_calls' => (int) $r['estimated_calls'],
        ], $rows);
    }

    public function conversationsSince(string $since): int
    {
        return (int) $this->db->value('SELECT COUNT(*) FROM {conversations} WHERE created_at >= ?', [$since]);
    }

    // ---- Admin: site index --------------------------------------------------

    /** @return array{items: list<array<string, mixed>>, total: int} */
    public function documents(int $offset, int $limit, string $q = ''): array
    {
        $where = '';
        $params = [];
        if ($q !== '') {
            $where = " WHERE (d.url LIKE ? ESCAPE '!' OR d.title LIKE ? ESCAPE '!')";
            $params = [self::like($q), self::like($q)];
        }
        $total = (int) $this->db->value('SELECT COUNT(*) FROM {documents} d' . $where, $params);
        $items = $this->db->all(
            'SELECT d.url, d.title, d.lang, d.source, d.status, d.fetched_at, (SELECT COUNT(*) FROM {chunks} c WHERE c.document_id = d.id) AS chunks
             FROM {documents} d' . $where . ' ORDER BY d.url LIMIT ' . max(1, $limit) . ' OFFSET ' . max(0, $offset),
            $params
        );
        return ['items' => $items, 'total' => $total];
    }

    public function documentExists(string $url): bool
    {
        return (bool) $this->db->value('SELECT 1 FROM {documents} WHERE url = ?', [$url]);
    }

    /** The latest change to the crawl queue, or null. */
    public function lastCrawlActivity(): ?string
    {
        $v = $this->db->value('SELECT MAX(updated_at) FROM {crawl_queue}');
        return $v !== null ? (string) $v : null;
    }

    public function meta(string $name): ?string
    {
        $v = $this->db->value('SELECT value FROM {meta} WHERE name = ?', [$name]);
        return $v !== null ? (string) $v : null;
    }

    public function setMeta(string $name, string $value): void
    {
        $this->db->replace('meta', ['name' => $name, 'value' => $value]);
    }

    /** A LIKE pattern for "contains $q", escaped with "!" (works the same on SQLite and MySQL). */
    private static function like(string $q): string
    {
        return '%' . str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $q) . '%';
    }

    private static function conversationSelect(): string
    {
        return "SELECT c.id, c.created_at, c.last_message_at, c.lang, c.start_page, c.message_count, c.ref, c.consent_at,
            (SELECT m.content FROM {messages} m WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY m.id LIMIT 1) AS first_question,
            (SELECT COUNT(*) FROM {messages} m WHERE m.conversation_id = c.id AND m.role = 'assistant' AND m.no_info = 1) AS unanswered,
            (SELECT COUNT(*) FROM {feedback} f JOIN {messages} m ON m.id = f.message_id WHERE m.conversation_id = c.id AND f.value < 0) AS down
            FROM {conversations} c";
    }

    // ---- Retention ----------------------------------------------------------

    /**
     * Deletes old chats, usage rows and leads; returns [conversations, usage rows, state rows, leads] deleted.
     * Also settles budget holds older than $staleHoldSeconds as spent in full (pass
     * limits.total_timeout + 120; no email is sent from here, Budget::sweep() does that) and deletes
     * {ai_costs} and {ai_budget} months older than 24 months.
     */
    public function cleanup(int $chatDays, int $usageDays, int $leadDays = 365, int $staleHoldSeconds = 160): array
    {
        Budget::settleStale($this->db, time() - max(1, $staleHoldSeconds));
        $oldest = gmdate('Y-m', gmmktime(0, 0, 0, (int) gmdate('n') - Budget::KEEP_MONTHS, 1, (int) gmdate('Y')));
        $this->db->run('DELETE FROM {ai_costs} WHERE month < ?', [$oldest]);
        $this->db->run('DELETE FROM {ai_budget} WHERE month < ? AND NOT EXISTS (SELECT 1 FROM {ai_holds} h WHERE h.month = {ai_budget}.month)', [$oldest]);
        $leads = $leadDays > 0
            ? $this->db->run('DELETE FROM {leads} WHERE created_at < ?', [Database::now(-$leadDays * 86400)])->rowCount()
            : 0;
        $chats = $chatDays > 0
            ? $this->db->run('DELETE FROM {conversations} WHERE last_message_at < ?', [Database::now(-$chatDays * 86400)])->rowCount()
            : 0;
        $usage = $usageDays > 0
            ? $this->db->run('DELETE FROM {ai_usage} WHERE created_at < ?', [Database::now(-$usageDays * 86400)])->rowCount()
            : 0;
        $state = $this->db->run('DELETE FROM {state} WHERE expires_at <= ?', [time()])->rowCount();
        return [$chats, $usage, $state, $leads];
    }
}

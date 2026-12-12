<?php

declare(strict_types=1);

namespace Yuzu\Store;

/**
 * Creates and upgrades Yuzu's tables. Each migration runs once; the applied
 * version is kept in {meta}. Safe to call on every install/upgrade.
 */
final class Schema
{
    public const VERSION = 5;

    public function __construct(private readonly Database $db)
    {
    }

    public function version(): int
    {
        if (!$this->tableExists($this->db->table('meta'))) {
            return 0;
        }
        return (int) $this->db->value("SELECT value FROM {meta} WHERE name = 'schema_version'");
    }

    /**
     * Every statement is safe to repeat (IF NOT EXISTS / existing index skipped), so an
     * install interrupted half-way can simply be run again.
     *
     * @param ?int $to stop at this version (tests build older databases with it); default the latest
     * @return int the version migrated to (Schema::VERSION by default, as before)
     */
    public function migrate(?int $to = null): int
    {
        $to = $to === null ? self::VERSION : max(0, min(self::VERSION, $to));
        $from = $this->version();
        for ($v = $from + 1; $v <= $to; $v++) {
            foreach ($this->migration($v) as $sql) {
                $sql = $this->db->sql($sql);
                if (preg_match('/^CREATE (?:UNIQUE )?INDEX (\w+) ON (\w+)/', $sql, $m) && $this->indexExists($m[2], $m[1])) {
                    continue;
                }
                if (preg_match('/^ALTER TABLE (\w+) ADD COLUMN (\w+)/', $sql, $m) && $this->columnExists($m[1], $m[2])) {
                    continue;
                }
                $this->db->exec($sql);
            }
            $this->db->replace('meta', ['name' => 'schema_version', 'value' => (string) $v]);
        }
        return $to === self::VERSION ? self::VERSION : max($from, $to);
    }

    private function tableExists(string $table): bool
    {
        if ($this->db->driver() === 'sqlite') {
            return $this->db->value("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [$table]) !== null;
        }
        return $this->db->value('SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?', [$table]) !== null;
    }

    private function columnExists(string $table, string $column): bool
    {
        if ($this->db->driver() === 'sqlite') {
            // PRAGMA takes no bound values; $table is a \w+ name from migration()
            foreach ($this->db->all("PRAGMA table_info('" . $table . "')") as $col) {
                if (($col['name'] ?? null) === $column) {
                    return true;
                }
            }
            return false;
        }
        return $this->db->value('SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?', [$table, $column]) !== null;
    }

    private function indexExists(string $table, string $index): bool
    {
        if ($this->db->driver() === 'sqlite') {
            return $this->db->value("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?", [$index]) !== null;
        }
        return $this->db->value('SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?', [$table, $index]) !== null;
    }

    /** @return list<string> */
    private function migration(int $version): array
    {
        $mysql = $this->db->driver() === 'mysql';
        $id = $mysql ? 'BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
        $ref = $mysql ? 'BIGINT UNSIGNED' : 'INTEGER';
        $big = $mysql ? 'BIGINT' : 'INTEGER';
        $time = $mysql ? 'DATETIME' : 'TEXT';
        $text = $mysql ? 'MEDIUMTEXT' : 'TEXT';
        $str = static fn (int $n) => $mysql ? "VARCHAR($n)" : 'TEXT';
        // On WordPress, the site's own charset and collation ($wpdb->get_charset_collate())
        $conn = $mysql ? $this->db->connection() : null;
        $end = !$mysql ? '' : ' ' . ($conn instanceof WpdbDriver ? $conn->tableOptions() : 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');

        return match ($version) {
            1 => [
                "CREATE TABLE IF NOT EXISTS {meta} (
                    name {$str(64)} NOT NULL PRIMARY KEY,
                    value $text NOT NULL
                )$end",

                "CREATE TABLE IF NOT EXISTS {settings} (
                    name {$str(120)} NOT NULL PRIMARY KEY,
                    value $text NOT NULL,
                    encrypted SMALLINT NOT NULL DEFAULT 0,
                    updated_at $time NOT NULL
                )$end",

                "CREATE TABLE IF NOT EXISTS {conversations} (
                    id $id,
                    token {$str(32)} NOT NULL UNIQUE,
                    ip_hash {$str(64)} NULL,
                    start_page {$str(255)} NULL,
                    lang {$str(8)} NULL,
                    message_count INTEGER NOT NULL DEFAULT 0,
                    created_at $time NOT NULL,
                    last_message_at $time NOT NULL
                )$end",
                "CREATE INDEX {conversations}_last ON {conversations} (last_message_at)",

                "CREATE TABLE IF NOT EXISTS {messages} (
                    id $id,
                    conversation_id $ref NOT NULL,
                    role {$str(16)} NOT NULL,
                    content $text NOT NULL,
                    page {$str(255)} NULL,
                    ip_hash {$str(64)} NULL,
                    provider {$str(40)} NULL,
                    model {$str(120)} NULL,
                    links_json $text NULL,
                    no_info SMALLINT NOT NULL DEFAULT 0,
                    created_at $time NOT NULL,
                    FOREIGN KEY (conversation_id) REFERENCES {conversations} (id) ON DELETE CASCADE
                )$end",
                "CREATE INDEX {messages}_conv ON {messages} (conversation_id, id)",
                "CREATE INDEX {messages}_ip ON {messages} (ip_hash, created_at)",
                "CREATE INDEX {messages}_created ON {messages} (created_at)",

                "CREATE TABLE IF NOT EXISTS {feedback} (
                    message_id $ref NOT NULL PRIMARY KEY,
                    value SMALLINT NOT NULL,
                    created_at $time NOT NULL,
                    FOREIGN KEY (message_id) REFERENCES {messages} (id) ON DELETE CASCADE
                )$end",

                "CREATE TABLE IF NOT EXISTS {ai_usage} (
                    id $id,
                    provider {$str(40)} NOT NULL,
                    model {$str(120)} NOT NULL,
                    purpose {$str(20)} NOT NULL,
                    status {$str(20)} NOT NULL,
                    http_status SMALLINT NULL,
                    input_tokens INTEGER NULL,
                    output_tokens INTEGER NULL,
                    total_tokens INTEGER NULL,
                    latency_ms INTEGER NOT NULL DEFAULT 0,
                    fallback_used SMALLINT NOT NULL DEFAULT 0,
                    error {$str(255)} NULL,
                    created_at $time NOT NULL
                )$end",
                "CREATE INDEX {ai_usage}_slot ON {ai_usage} (provider, model, status, created_at)",
                "CREATE INDEX {ai_usage}_created ON {ai_usage} (created_at)",

                "CREATE TABLE IF NOT EXISTS {state} (
                    name {$str(190)} NOT NULL PRIMARY KEY,
                    value $text NOT NULL,
                    expires_at INTEGER NOT NULL
                )$end",

                "CREATE TABLE IF NOT EXISTS {facts} (
                    id $id,
                    topic {$str(190)} NOT NULL,
                    fact $text NOT NULL,
                    lang {$str(8)} NOT NULL DEFAULT 'en',
                    url {$str(500)} NULL,
                    always_include SMALLINT NOT NULL DEFAULT 0,
                    active SMALLINT NOT NULL DEFAULT 1,
                    sort INTEGER NOT NULL DEFAULT 0,
                    updated_at $time NOT NULL
                )$end",
            ],

            // Site knowledge: crawled pages split into chunks, and a word index for search
            2 => [
                "CREATE TABLE IF NOT EXISTS {documents} (
                    id $id,
                    url {$str(500)} NOT NULL UNIQUE,
                    title {$str(255)} NOT NULL DEFAULT '',
                    description {$str(500)} NULL,
                    lang {$str(8)} NULL,
                    source {$str(20)} NOT NULL DEFAULT 'crawl',
                    content_hash {$str(64)} NULL,
                    status {$str(16)} NOT NULL DEFAULT 'ok',
                    error {$str(255)} NULL,
                    fetched_at $time NULL,
                    created_at $time NOT NULL
                )$end",

                "CREATE TABLE IF NOT EXISTS {chunks} (
                    id $id,
                    document_id $ref NOT NULL,
                    seq INTEGER NOT NULL DEFAULT 0,
                    heading {$str(255)} NOT NULL DEFAULT '',
                    text $text NOT NULL,
                    length INTEGER NOT NULL DEFAULT 0,
                    FOREIGN KEY (document_id) REFERENCES {documents} (id) ON DELETE CASCADE
                )$end",
                "CREATE INDEX {chunks}_doc ON {chunks} (document_id, seq)",

                "CREATE TABLE IF NOT EXISTS {terms} (
                    term {$str(64)} NOT NULL,
                    chunk_id $ref NOT NULL,
                    tf SMALLINT NOT NULL,
                    PRIMARY KEY (term, chunk_id),
                    FOREIGN KEY (chunk_id) REFERENCES {chunks} (id) ON DELETE CASCADE
                )$end",
                "CREATE INDEX {terms}_chunk ON {terms} (chunk_id)",

                "CREATE TABLE IF NOT EXISTS {crawl_queue} (
                    url {$str(500)} NOT NULL PRIMARY KEY,
                    depth INTEGER NOT NULL DEFAULT 0,
                    source {$str(16)} NOT NULL DEFAULT 'link',
                    status {$str(16)} NOT NULL DEFAULT 'queued',
                    attempts SMALLINT NOT NULL DEFAULT 0,
                    error {$str(255)} NULL,
                    updated_at $time NOT NULL
                )$end",
                "CREATE INDEX {crawl_queue}_status ON {crawl_queue} (status, depth)",
            ],
            // Leads (personal fields encrypted, blind indexes for exact search), conversation refs and consent
            3 => [
                "CREATE TABLE IF NOT EXISTS {leads} (
                    id $id,
                    conversation_id $ref NULL,
                    name_enc $text NOT NULL,
                    phone_enc $text NOT NULL,
                    email_enc $text NULL,
                    message_enc $text NULL,
                    fields_json_enc $text NULL,
                    phone_hash {$str(64)} NOT NULL,
                    email_hash {$str(64)} NULL,
                    status {$str(16)} NOT NULL DEFAULT 'new',
                    note $text NULL,
                    page {$str(255)} NULL,
                    lang {$str(8)} NULL,
                    consent_at $time NULL,
                    consent_version {$str(8)} NULL,
                    notified SMALLINT NOT NULL DEFAULT 0,
                    ip_hash {$str(64)} NULL,
                    created_at $time NOT NULL,
                    updated_at $time NOT NULL,
                    FOREIGN KEY (conversation_id) REFERENCES {conversations} (id) ON DELETE SET NULL
                )$end",
                "CREATE INDEX {leads}_conv ON {leads} (conversation_id)",
                "CREATE INDEX {leads}_phone ON {leads} (phone_hash)",
                "CREATE INDEX {leads}_email ON {leads} (email_hash)",
                "CREATE INDEX {leads}_ip ON {leads} (ip_hash, created_at)",
                "CREATE INDEX {leads}_created ON {leads} (created_at)",
                "CREATE INDEX {leads}_status ON {leads} (status, id)",

                // Added without UNIQUE (SQLite can't add a constraint), then a unique index: NULLs never collide on either database
                "ALTER TABLE {conversations} ADD COLUMN ref {$str(12)} NULL",
                "ALTER TABLE {conversations} ADD COLUMN consent_at $time NULL",
                "CREATE UNIQUE INDEX {conversations}_ref ON {conversations} (ref)",
            ],

            // MySQL/MariaDB: compare search terms and URLs byte for byte. With the table's unicode_ci
            // collation "café" = "cafe" (duplicate key in {terms}) and /Page = /page (one document).
            // SQLite already compares these exactly.
            4 => $mysql ? [
                "ALTER TABLE {terms} MODIFY term VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL",
                "ALTER TABLE {documents} MODIFY url VARCHAR(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL",
                "ALTER TABLE {crawl_queue} MODIFY url VARCHAR(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL",
            ] : [],

            // Spending protection (spec/v0.2.md 3.5). Money is in integer micro-dollars.
            5 => [
                // Per-call cost and attribution. No foreign key on conversation_id: usage rows outlive
                // deleted conversations (a bare id), and SQLite can't add a constraint with ALTER TABLE.
                "ALTER TABLE {ai_usage} ADD COLUMN conversation_id $ref NULL",
                "ALTER TABLE {ai_usage} ADD COLUMN billing {$str(8)} NOT NULL DEFAULT 'free'",
                "ALTER TABLE {ai_usage} ADD COLUMN cost_micros $big NOT NULL DEFAULT 0",
                "ALTER TABLE {ai_usage} ADD COLUMN tokens_estimated SMALLINT NOT NULL DEFAULT 0",
                "CREATE INDEX {ai_usage}_conv ON {ai_usage} (conversation_id)",

                // One row per UTC month: the running total used by the budget check
                "CREATE TABLE IF NOT EXISTS {ai_budget} (
                    month {$str(7)} NOT NULL PRIMARY KEY,
                    spent_micros $big NOT NULL DEFAULT 0,
                    reserved_micros $big NOT NULL DEFAULT 0,
                    warned_at $time NULL,
                    stopped_at $time NULL,
                    updated_at $time NOT NULL
                )$end",

                // Money set aside for calls in flight (created_at: Unix time; BIGINT so it outlives 2038)
                "CREATE TABLE IF NOT EXISTS {ai_holds} (
                    id $id,
                    month {$str(7)} NOT NULL,
                    slot {$str(170)} NOT NULL,
                    micros $big NOT NULL,
                    created_at $big NOT NULL
                )$end",
                "CREATE INDEX {ai_holds}_created ON {ai_holds} (created_at)",

                // Monthly totals per provider and model (kept 24 months; not cut by retention.usage_days)
                "CREATE TABLE IF NOT EXISTS {ai_costs} (
                    month {$str(7)} NOT NULL,
                    provider {$str(40)} NOT NULL,
                    model {$str(120)} NOT NULL,
                    calls INTEGER NOT NULL DEFAULT 0,
                    input_tokens $big NOT NULL DEFAULT 0,
                    output_tokens $big NOT NULL DEFAULT 0,
                    cost_micros $big NOT NULL DEFAULT 0,
                    estimated_calls INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (month, provider, model)
                )$end",
            ],
            default => [],
        };
    }
}

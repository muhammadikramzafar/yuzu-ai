<?php

declare(strict_types=1);

namespace Yuzu\Leads;

use Yuzu\Store\Database;
use Yuzu\Store\Store;
use Yuzu\Support\Crypto;

/**
 * Leads in the database. Personal fields (name, phone, email, message, pack fields) are
 * encrypted with AES-256-GCM, bound to their field (AAD "lead:<field>"); phone and email
 * also get a blind index (keyed hash of the normalised value) so they can be found exactly.
 */
final class LeadStore
{
    public const STATUSES = ['new', 'contacted', 'closed'];
    /** Name search decrypts in PHP, so it looks at the newest this many leads. */
    public const NAME_SEARCH_LIMIT = 5000;

    private const SELECT = 'SELECT l.*, c.ref AS ref FROM {leads} l LEFT JOIN {conversations} c ON c.id = l.conversation_id';

    public function __construct(private readonly Database $db, private readonly Crypto $crypto)
    {
    }

    public function phoneHash(string $e164): string
    {
        return $this->crypto->blindIndex('phone', $e164);
    }

    public function emailHash(string $email): string
    {
        return $this->crypto->blindIndex('email', mb_strtolower(trim($email)));
    }

    /**
     * @param array{conversation_id: ?int, name: string, phone: string, email: ?string, message: ?string,
     *   fields: array<string, string>, page: ?string, lang: string, ip_hash: ?string, consent_at: ?string} $lead phone in E.164
     */
    public function create(array $lead): int
    {
        $now = Database::now();
        return $this->db->insert('leads', [
            'conversation_id' => $lead['conversation_id'],
            'name_enc' => $this->enc('name', $lead['name']),
            'phone_enc' => $this->enc('phone', $lead['phone']),
            'email_enc' => $lead['email'] !== null && $lead['email'] !== '' ? $this->enc('email', $lead['email']) : null,
            'message_enc' => $lead['message'] !== null && $lead['message'] !== '' ? $this->enc('message', $lead['message']) : null,
            'fields_json_enc' => $lead['fields'] !== [] ? $this->enc('fields', (string) json_encode($lead['fields'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)) : null,
            'phone_hash' => $this->phoneHash($lead['phone']),
            'email_hash' => $lead['email'] !== null && $lead['email'] !== '' ? $this->emailHash($lead['email']) : null,
            'status' => 'new',
            'note' => null,
            'page' => $lead['page'],
            'lang' => $lead['lang'],
            'consent_at' => $lead['consent_at'],
            'consent_version' => $lead['consent_at'] !== null ? 'v1' : null,
            'notified' => 0,
            'ip_hash' => $lead['ip_hash'],
            'created_at' => $now,
            'updated_at' => $now,
        ]);
    }

    /** @return array<string, mixed>|null decrypted */
    public function get(int $id): ?array
    {
        $row = $this->db->one(self::SELECT . ' WHERE l.id = ?', [$id]);
        return $row !== null ? $this->decrypt($row) : null;
    }

    /**
     * Leads for the admin list, newest first. $q: a ref, an exact phone or email (blind index),
     * or part of a name (decrypted and filtered here, over the newest NAME_SEARCH_LIMIT leads).
     *
     * @return array{items: list<array<string, mixed>>, total: int}
     */
    public function list(int $offset, int $limit, string $q = '', string $status = 'all'): array
    {
        $where = [];
        $params = [];
        if ($status !== 'all' && in_array($status, self::STATUSES, true)) {
            $where[] = 'l.status = ?';
            $params[] = $status;
        }
        $q = trim($q);
        $nameSearch = false;
        if ($q !== '') {
            $ref = Store::normaliseRef($q);
            $phone = Phone::normalise($q);
            if ($ref !== null && preg_match('/^yz/i', $q)) {
                $where[] = 'c.ref = ?';
                $params[] = $ref;
            } elseif (str_contains($q, '@')) {
                $where[] = 'l.email_hash = ?';
                $params[] = $this->emailHash($q);
            } elseif ($phone !== null) {
                $where[] = 'l.phone_hash = ?';
                $params[] = $this->phoneHash($phone);
            } else {
                $nameSearch = true;
            }
        }
        $sqlWhere = $where !== [] ? ' WHERE ' . implode(' AND ', $where) : '';
        $limit = max(1, $limit);
        $offset = max(0, $offset);

        if (!$nameSearch) {
            $total = (int) $this->db->value('SELECT COUNT(*) FROM {leads} l LEFT JOIN {conversations} c ON c.id = l.conversation_id' . $sqlWhere, $params);
            $rows = $this->db->all(self::SELECT . $sqlWhere . " ORDER BY l.id DESC LIMIT $limit OFFSET $offset", $params);
            return ['items' => array_map($this->decrypt(...), $rows), 'total' => $total];
        }

        $needle = mb_strtolower($q);
        $found = [];
        foreach ($this->db->all(self::SELECT . $sqlWhere . ' ORDER BY l.id DESC LIMIT ' . self::NAME_SEARCH_LIMIT, $params) as $row) {
            $lead = $this->decrypt($row);
            if ($lead['name'] !== null && str_contains(mb_strtolower($lead['name']), $needle)) {
                $found[] = $lead;
            }
        }
        return ['items' => array_slice($found, $offset, $limit), 'total' => count($found)];
    }

    /** Newest first, for the CSV export. @return list<array<string, mixed>> */
    public function export(string $status = 'all', int $max = 10000): array
    {
        $where = $status !== 'all' && in_array($status, self::STATUSES, true) ? ' WHERE l.status = ?' : '';
        $rows = $this->db->all(self::SELECT . $where . ' ORDER BY l.id DESC LIMIT ' . max(1, $max), $where !== '' ? [$status] : []);
        return array_map($this->decrypt(...), $rows);
    }

    /** @return list<array<string, mixed>> */
    public function findByPhone(string $e164): array
    {
        return array_map($this->decrypt(...), $this->db->all(self::SELECT . ' WHERE l.phone_hash = ? ORDER BY l.id DESC', [$this->phoneHash($e164)]));
    }

    /** @return list<array<string, mixed>> */
    public function findByEmail(string $email): array
    {
        return array_map($this->decrypt(...), $this->db->all(self::SELECT . ' WHERE l.email_hash = ? ORDER BY l.id DESC', [$this->emailHash($email)]));
    }

    /** @return list<array<string, mixed>> */
    public function findByConversation(int $conversationId): array
    {
        return array_map($this->decrypt(...), $this->db->all(self::SELECT . ' WHERE l.conversation_id = ? ORDER BY l.id DESC', [$conversationId]));
    }

    /** @return list<int> */
    public function idsForConversation(int $conversationId): array
    {
        return array_map('intval', array_column($this->db->all('SELECT id FROM {leads} WHERE conversation_id = ? ORDER BY id', [$conversationId]), 'id'));
    }

    public function countForConversation(int $conversationId): int
    {
        return (int) $this->db->value('SELECT COUNT(*) FROM {leads} WHERE conversation_id = ?', [$conversationId]);
    }

    /** @param array{status?: string, note?: ?string} $changes */
    public function update(int $id, array $changes): void
    {
        $sets = [];
        $params = [];
        if (isset($changes['status']) && in_array($changes['status'], self::STATUSES, true)) {
            $sets[] = 'status = ?';
            $params[] = $changes['status'];
        }
        if (array_key_exists('note', $changes)) {
            $sets[] = 'note = ?';
            $params[] = $changes['note'];
        }
        if ($sets === []) {
            return;
        }
        $sets[] = 'updated_at = ?';
        $params[] = Database::now();
        $params[] = $id;
        $this->db->run('UPDATE {leads} SET ' . implode(', ', $sets) . ' WHERE id = ?', $params);
    }

    public function setNotified(int $id): void
    {
        $this->db->run('UPDATE {leads} SET notified = 1 WHERE id = ?', [$id]);
    }

    public function delete(int $id): bool
    {
        return $this->db->run('DELETE FROM {leads} WHERE id = ?', [$id])->rowCount() > 0;
    }

    public function deleteForConversation(int $conversationId): int
    {
        return $this->db->run('DELETE FROM {leads} WHERE conversation_id = ?', [$conversationId])->rowCount();
    }

    private function enc(string $field, string $plain): string
    {
        return $this->crypto->encrypt($plain, 'lead:' . $field);
    }

    private function dec(string $field, mixed $stored): ?string
    {
        return is_string($stored) && $stored !== '' ? $this->crypto->decrypt($stored, 'lead:' . $field) : null;
    }

    /** @param array<string, mixed> $row @return array<string, mixed> */
    private function decrypt(array $row): array
    {
        $fields = $this->dec('fields', $row['fields_json_enc'] ?? null);
        $fields = $fields !== null ? json_decode($fields, true) : [];
        return [
            'id' => (int) $row['id'],
            'created_at' => (string) $row['created_at'],
            'updated_at' => (string) $row['updated_at'],
            'name' => $this->dec('name', $row['name_enc']),
            'phone' => $this->dec('phone', $row['phone_enc']),
            'email' => $this->dec('email', $row['email_enc'] ?? null),
            'message' => $this->dec('message', $row['message_enc'] ?? null),
            'fields' => is_array($fields) ? $fields : [],
            'status' => (string) $row['status'],
            'note' => $row['note'] !== null ? (string) $row['note'] : null,
            'page' => $row['page'] !== null ? (string) $row['page'] : null,
            'lang' => $row['lang'] !== null ? (string) $row['lang'] : null,
            'conversation_id' => $row['conversation_id'] !== null ? (int) $row['conversation_id'] : null,
            'ref' => isset($row['ref']) && $row['ref'] !== null ? (string) $row['ref'] : null,
            'notified' => (bool) $row['notified'],
            'consent_at' => $row['consent_at'] !== null ? (string) $row['consent_at'] : null,
            'consent_version' => $row['consent_version'] !== null ? (string) $row['consent_version'] : null,
        ];
    }
}

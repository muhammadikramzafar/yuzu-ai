<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Events;

/**
 * A visitor left their details in the chat. Listen to it to notify your team (Slack, Mail, CRM):
 *
 *   Event::listen(fn (LeadCreated $e) => Notification::route('slack', ...)->notify(new NewLead($e->lead)));
 *
 * $lead is the decrypted lead: id, name, phone (E.164), email, message, fields (pack fields),
 * page, lang, ref, conversation_id, status, created_at. It is personal data: a queued listener
 * stores it in your queue backend, so prefer passing only the id and reading it again there
 * (Yuzu::leads()->get($id)).
 */
final class LeadCreated
{
    /** @param array<string, mixed> $lead */
    public function __construct(public readonly array $lead)
    {
    }

    public function id(): int
    {
        return (int) ($this->lead['id'] ?? 0);
    }
}

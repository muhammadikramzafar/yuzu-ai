<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Tests\Feature;

use Illuminate\Support\Facades\Event;
use Yuzu\Laravel\Events\LeadCreated;
use Yuzu\Laravel\Tests\TestCase;

final class LeadEventTest extends TestCase
{
    public function test_a_lead_from_the_chat_dispatches_the_event_and_mails_through_laravel(): void
    {
        Event::fake([LeadCreated::class]);
        $this->yuzu()->settings()->save('leads.notify_email', 'sales@shop.example');

        // The mock provider ends its reply with the lead marker when asked with #lead
        $chat = $this->postJson('/yuzu/chat', ['message' => 'I want a viewing please #lead'], ['Origin' => self::SITE]);
        $chat->assertOk()->assertJson(['offer_lead' => true]);

        $this->postJson('/yuzu/lead', [
            'conversation' => $chat->json('conversation'),
            'fields' => ['name' => 'Sara', 'phone' => '050 123 4567', 'email' => 'sara@example.com'],
            'consent' => true,
            'website' => '',
            'lang' => 'en',
        ], ['Origin' => self::SITE])->assertOk()->assertJson(['ok' => true]);

        Event::assertDispatched(LeadCreated::class, static fn (LeadCreated $e) => $e->lead['name'] === 'Sara'
            && $e->lead['phone'] === '+971501234567' && $e->id() > 0 && str_starts_with((string) $e->lead['ref'], 'YZ-'));

        $sent = $this->app->make('mail.manager')->mailer('array')->getSymfonyTransport()->messages();
        $this->assertCount(1, $sent);
        $email = $sent[0]->getOriginalMessage();
        $this->assertSame('sales@shop.example', $email->getTo()[0]->getAddress());
        $this->assertStringContainsString('New lead', (string) $email->getSubject());
        $this->assertStringContainsString('Sara', (string) $email->getTextBody());
    }
}

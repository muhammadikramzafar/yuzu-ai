<?php

declare(strict_types=1);

namespace Yuzu\Config;

final class Defaults
{
    /** @return array<string, mixed> */
    public static function all(): array
    {
        return [
            'enabled' => true,

            // No allow_paid default: it is a legacy host-config value now (spec/v0.2.md 2.1). Every reader
            // uses Settings::strictTrue('allow_paid'), so unset means off, exactly as the old false default.

            'site' => [
                'name' => 'this website',
                'url' => '',
                'description' => '',
            ],

            'assistant' => [
                'name' => 'Yuzu',
                'topics' => 'its products, services, content and how to get in touch',
                // Optional extra scope line for the prompt, e.g. "3. Programming questions."
                'extra_scope' => '',
                'contact_url' => '',
                'whatsapp' => '',
                'greeting' => [
                    'en' => 'Hi! How can I help you today?',
                    'ar' => 'مرحباً! كيف أقدر أساعدك اليوم؟',
                ],
                'starters' => ['en' => [], 'ar' => []],
                'color' => '#FACC15',
                'position' => 'right',
                // auto follows the visitor's system; light or dark fixes it (e.g. for an always-dark site)
                'theme' => 'auto',
                'branding' => true,
            ],

            // Extra origins allowed to call the API besides the site URL, e.g. "https://www.example.com"
            'allowed_origins' => [],

            // Providers in the order they are tried; empty = the catalog's default chain.
            'chain' => [],

            // AI mode and paid providers (spec/v0.2.md sections 1-3). Paid models are called only in a
            // paid mode, with a budget above 0 and a valid confirmation. Not part of PUT api/settings.
            'ai' => [
                // free_only, free_first, paid_first or paid_only; anything else reads as free_only
                'mode' => 'free_only',
                'budget' => [
                    // USD per UTC calendar month; 0 = no paid calls
                    'monthly_usd' => 0,
                    // empty = leads.notify_email
                    'notify_email' => '',
                ],
                // Set only by PUT api/ai with confirm: true, or by host config.
                'paid_confirmed' => false,
                'paid_confirmed_budget' => 0,
                // Plan per provider whose billing is "plan": free or paid
                'plans' => ['groq' => 'free', 'cloudflare' => 'free', 'gemini' => 'free', 'sambanova' => 'free'],
                // Owner prices: "provider:model" => ['input' => USD per 1M tokens, 'output' => USD per 1M tokens]
                'prices' => [],
                'custom' => [
                    'label' => 'Custom endpoint',
                    'self_hosted' => false,
                    // Host config only: allow a custom endpoint on a private address.
                    'allow_private' => false,
                ],
            ],

            'geo' => [
                // Read the visitor's country from CF-IPCountry. Safe only when the origin accepts Cloudflare traffic only.
                'trust_cloudflare' => false,
            ],

            'limits' => [
                'max_input_chars' => 2000,
                'max_output_tokens' => 1200,
                'temperature' => 0.4,
                'history_messages' => 6,
                'max_facts_chars' => 7000,
                'connect_timeout' => 5,
                'timeout' => 25,
                'total_timeout' => 40,
                'per_ip_hour' => 20,
                'per_ip_day' => 60,
                'per_conversation' => 30,
                'per_provider_day' => 900,
                'cooldown_rate_limit' => 60,
                'cooldown_broken' => 3600,
            ],

            // Business type: extra prompt rules, starters, lead fields and search synonyms (spec/packs/)
            'pack' => 'general',

            'leads' => [
                'enabled' => true,
                // name and phone are always required; these are "optional", "required" or "off"
                'fields' => ['email' => 'optional', 'message' => 'optional'],
                'offer_on_no_info' => true,
                'notify_email' => '',
                'webhook_url' => '',
            ],

            // enabled false = "always open"; up to 2 ranges a day, HH:MM 24 h
            'hours' => [
                'enabled' => false,
                'timezone' => 'Asia/Dubai',
                'week' => [
                    'mon' => [['09:00', '18:00']], 'tue' => [['09:00', '18:00']], 'wed' => [['09:00', '18:00']],
                    'thu' => [['09:00', '18:00']], 'fri' => [['09:00', '18:00']], 'sat' => [], 'sun' => [],
                ],
                'closed_dates' => [],
                'closed_note' => ['en' => '', 'ar' => ''],
            ],

            'privacy' => [
                'require_consent' => false,
                'notice' => ['en' => '', 'ar' => ''],
                'policy_url' => '',
            ],

            'crawl' => [
                // Crawl hosts on private, loopback, link-local or unique-local addresses.
                // Host config only (not in the admin panel); dev mode allows them anyway.
                'allow_private' => false,
            ],

            'retention' => [
                'chat_days' => 30,
                'usage_days' => 180,
                'lead_days' => 365,
            ],
        ];
    }
}

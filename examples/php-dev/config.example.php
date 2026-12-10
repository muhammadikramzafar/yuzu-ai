<?php

// Copy to config.local.php (git-ignored) and fill in at least one free key.
return [
    'keys' => [
        'groq' => ['key' => ''],                          // https://console.groq.com/keys
        'openrouter' => ['key' => ''],                    // https://openrouter.ai/settings/keys
        'cloudflare' => ['account' => '', 'key' => ''],   // Workers AI > Read token
    ],
    'config' => [
        'site' => [
            'name' => 'Yuzu dev site',
            'description' => 'A local test site for Yuzu AI.',
        ],
    ],
];

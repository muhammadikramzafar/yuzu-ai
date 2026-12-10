<?php

declare(strict_types=1);

namespace Yuzu\Chat;

use RuntimeException;
use Yuzu\Config\Defaults;
use Yuzu\Config\Settings;
use Yuzu\Support\Hours;
use Yuzu\Support\Text;

/** Fills the system prompt template (a copy of spec/prompts/system.txt). */
final class PromptBuilder
{
    private const LEAD_RULE = '- When the visitor asks for a viewing, a callback, a quote or to be contacted, reply in one or two sentences that you can pass '
        . 'their request to the team and that a short form will appear below this message. Do not write the form, its fields, HTML or a list '
        . 'of details yourself, and never ask for their name, phone number or email in the chat. '
        . 'Then add the marker [[lead]] on its own line at the very end of your reply.';

    /** Stands in for the facts until every other placeholder is filled */
    private const FACTS = "\x00yuzu-facts\x00";

    private string $template;

    /** @param array<string, mixed> $pack the business pack (Packs::get); [] = none */
    public function __construct(private readonly Settings $settings, ?string $templateFile = null, private readonly array $pack = [])
    {
        $templateFile ??= self::defaultTemplate();
        $template = is_file($templateFile) ? file_get_contents($templateFile) : false;
        if ($template === false || $template === '') {
            // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- exception messages are never echoed to visitors (the API returns generic errors)
            throw new RuntimeException('Yuzu: system prompt template missing or empty: ' . $templateFile
                . '. It was probably left out when the site was deployed (some deploys skip certain file types); '
                . 'upload it with the rest of the Yuzu core files.');
        }
        $this->template = str_replace("\r\n", "\n", $template);
    }

    public function build(string $facts, ?string $page): string
    {
        $s = $this->settings;
        // The widget sends location.pathname (the full path), so it joins the origin, not a sub-folder site URL
        $siteUrl = rtrim((string) $s->get('site.url', ''), '/');
        $origin = Text::origin((string) $s->get('site.url', '')) ?? '';
        $pageUrl = $origin . ($page ?? '/');

        $extra = trim((string) $s->get('assistant.extra_scope', ''));
        $rules = trim((string) ($this->pack['prompt'] ?? ''));

        $vars = [
            'assistant_name' => (string) $s->get('assistant.name', 'Yuzu'),
            'site_name' => (string) $s->get('site.name', 'this website'),
            'site_url' => $siteUrl !== '' ? $siteUrl : 'this website',
            'site_description' => trim((string) $s->get('site.description', '')),
            'today' => gmdate('j F Y'),
            'page_url' => $pageUrl,
            'topics' => $this->topics(),
            'extra_scope' => $extra !== '' ? $extra : '',
            'contact' => $this->contact(),
            'hours' => (new Hours((array) $s->get('hours', [])))->promptLine(),
            'lead_rule' => $s->bool('leads.enabled', true) ? self::LEAD_RULE : '',
            'business_rules' => $rules !== '' ? "BUSINESS RULES\n" . $rules : '',
            'facts' => $facts !== '' ? self::FACTS : '',
        ];

        // A placeholder alone on its line disappears with its line when empty
        $prompt = (string) preg_replace_callback('/^\{\{([a-z_]+)\}\}\n/m', static fn ($m) => ($vars[$m[1]] ?? '') !== '' ? $vars[$m[1]] . "\n" : '', $this->template);
        $prompt = (string) preg_replace_callback('/\{\{([a-z_]+)\}\}/', static fn ($m) => $vars[$m[1]] ?? '', $prompt);
        $prompt = (string) preg_replace("/\n{3,}/", "\n\n", $prompt);
        // The facts go in last and untouched, so page text with "{{...}}" is never filled in or reshaped
        $at = strrpos($prompt, self::FACTS);
        return $at === false ? $prompt : substr($prompt, 0, $at) . $facts . substr($prompt, $at + strlen(self::FACTS));
    }

    /**
     * The built-in template: prompts/system.txt, or the old prompts/system.md when only that one is there
     * (an install upgraded by copying files over the top).
     */
    public static function defaultTemplate(?string $dir = null): string
    {
        $dir ??= dirname(__DIR__, 2) . '/resources/prompts';
        $txt = $dir . '/system.txt';
        $md = $dir . '/system.md';
        return !is_file($txt) && is_file($md) ? $md : $txt;
    }

    /** The owner's topics; the pack's when the owner left them empty (or at the default). */
    private function topics(): string
    {
        $topics = trim((string) $this->settings->get('assistant.topics', ''));
        $packTopics = trim((string) ($this->pack['topics'] ?? ''));
        if ($packTopics !== '' && ($topics === '' || $topics === Defaults::all()['assistant']['topics'])) {
            return $packTopics;
        }
        return $topics;
    }

    private function contact(): string
    {
        $parts = [];
        $wa = trim((string) $this->settings->get('assistant.whatsapp', ''));
        $url = trim((string) $this->settings->get('assistant.contact_url', ''));
        if ($wa !== '') {
            $parts[] = 'WhatsApp (' . $wa . ')';
        }
        if ($url !== '') {
            $parts[] = 'the contact page (' . $url . ')';
        }
        return $parts !== [] ? implode(' or ', $parts) : 'the contact details on this website';
    }
}

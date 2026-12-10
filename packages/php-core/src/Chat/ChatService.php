<?php

declare(strict_types=1);

namespace Yuzu\Chat;

use Yuzu\Ai\CallContext;
use Yuzu\Ai\Router;
use Yuzu\Config\Settings;
use Yuzu\Http\Response;
use Yuzu\Knowledge\KnowledgeBase;
use Yuzu\Leads\LeadStore;
use Yuzu\Store\Database;
use Yuzu\Store\Store;
use Yuzu\Support\Crypto;
use Yuzu\Support\Messages;
use Yuzu\Support\Text;

/** One visitor message in, one assistant reply out — with limits, history and logging. */
final class ChatService
{
    public function __construct(
        private readonly Settings $settings,
        private readonly Store $store,
        private readonly Router $router,
        private readonly KnowledgeBase $knowledge,
        private readonly PromptBuilder $prompts,
        private readonly Crypto $crypto,
        private readonly ?LeadStore $leads = null,
    ) {
    }

    /**
     * @param array<string, mixed> $input message, conversation, page, lang
     * @param ?string $country the visitor's country (geo routing only; never stored or sent to a provider)
     */
    public function chat(array $input, string $ip, ?string $country = null): Response
    {
        $raw = is_string($input['message'] ?? null) ? $input['message'] : '';
        $message = Text::clean($raw);
        $lang = Text::lang($message, is_string($input['lang'] ?? null) ? $input['lang'] : null);

        if (!$this->settings->bool('enabled', true)) {
            return $this->error(503, 'disabled', $lang);
        }
        if ($message === '') {
            return $this->error(400, 'invalid', $lang);
        }
        $max = $this->settings->int('limits.max_input_chars', 2000);
        if (mb_strlen($message) > $max) {
            return $this->error(400, 'too_long', $lang, ['max' => number_format($max)]);
        }
        if (!$this->router->ready()) {
            return $this->error(503, 'unavailable', $lang);
        }

        $page = Text::validPage(is_string($input['page'] ?? null) ? $input['page'] : null);
        $ipHash = $this->crypto->hashIp($ip);

        $token = is_string($input['conversation'] ?? null) ? $input['conversation'] : '';
        $conversation = $token !== '' ? $this->store->conversation($token) : null;
        // With privacy.require_consent, chats only run in a conversation consented through POST /consent
        if ($this->settings->bool('privacy.require_consent', false) && ($conversation === null || empty($conversation['consent_at']))) {
            return $this->error(400, 'consent_required', $lang);
        }

        // Counted in the state table, not from stored messages, so deleting a chat (/forget,
        // retention, admin erase) never gives the visitor more questions
        $dayKey = 'rl:chat:day:' . $ipHash;
        $hourKey = 'rl:chat:hour:' . $ipHash;
        if ($this->store->hit($dayKey, 86400) > $this->settings->int('limits.per_ip_day', 60)) {
            return $this->error(429, 'rate_limited', $lang)->withHeader('Retry-After', '86400');
        }
        if ($this->store->hit($hourKey, 3600) > $this->settings->int('limits.per_ip_hour', 20)) {
            $this->store->unhit($dayKey);
            return $this->error(429, 'rate_limited', $lang)->withHeader('Retry-After', '3600');
        }
        $uncount = function () use ($dayKey, $hourKey): void {
            $this->store->unhit($dayKey);
            $this->store->unhit($hourKey);
        };

        if ($conversation === null) {
            $conversation = $this->store->createConversation($ipHash, $page, $lang);
        }
        if ((int) $conversation['message_count'] >= $this->settings->int('limits.per_conversation', 30)) {
            $uncount();
            return $this->error(400, 'conversation_full', $lang);
        }

        $conversationId = (int) $conversation['id'];
        // Every AI call for this message (the cross-language search included) carries the
        // conversation for usage rows and the country for geo routing
        $ctx = new CallContext($conversationId, $country, 'chat');
        return $this->router->within($ctx, fn (): Response => $this->answer($ctx, $conversation, $message, $lang, $page, $ipHash, $uncount));
    }

    /**
     * @param array<string, mixed> $conversation
     * @param callable(): void $uncount
     */
    private function answer(CallContext $ctx, array $conversation, string $message, string $lang, ?string $page, string $ipHash, callable $uncount): Response
    {
        $conversationId = (int) $conversation['id'];
        $history = $this->store->history($conversationId, $this->settings->int('limits.history_messages', 6));
        $userMessageId = $this->store->addMessage($conversationId, 'user', $message, ['page' => $page, 'ip_hash' => $ipHash]);

        // Short follow-ups ("which ones are in Dubai Marina?") also search with the previous question
        $search = $message;
        if (mb_strlen($message) < 80) {
            for ($i = count($history) - 1; $i >= 0; $i--) {
                if ($history[$i]['role'] === 'user') {
                    $search = $history[$i]['content'] . ' ' . $message;
                    break;
                }
            }
        }
        $maxFacts = $this->settings->int('limits.max_facts_chars', 7000);
        $knowledge = $this->knowledge->retrieve($search, $page, $lang, $maxFacts);
        $links = $knowledge['links'];
        if ($search !== $message) {
            // The chips must fit the latest message, not pages that matched only the earlier question.
            // A follow-up that matches nothing on its own ("tell me more") keeps the topic's chips.
            $own = $this->knowledge->retrieve($message, $page, $lang, $maxFacts);
            if ($own['links'] !== []) {
                $links = $own['links'];
            }
        }

        $messages = [['role' => 'system', 'content' => $this->prompts->build($knowledge['facts'], $page)]];
        foreach ($history as $h) {
            $messages[] = ['role' => $h['role'], 'content' => mb_substr($h['content'], 0, 1500)];
        }
        $messages[] = ['role' => 'user', 'content' => $message];

        $result = $this->router->generate($messages, 'chat', [], $ctx);
        if (!$result->ok) {
            // Nothing was answered: forget the question so a retry is not stored (or counted) twice
            $this->store->removeMessage($conversationId, $userMessageId);
            $uncount();
            return $this->error(503, 'unavailable', $lang, [], (string) $conversation['token']);
        }

        [$reply, $noInfo] = Text::stripNoInfo($result->text);
        [$reply, $leadMarker] = Text::stripLead($reply);
        $id = $this->store->addMessage($conversationId, 'assistant', $reply, [
            'provider' => $result->provider,
            'model' => $result->model,
            'links_json' => $links !== [] ? json_encode($links, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) : null,
            'no_info' => $noInfo,
        ]);

        return Response::json(200, [
            'ok' => true,
            'conversation' => (string) $conversation['token'],
            'message_id' => $id,
            'reply' => $reply,
            'links' => $links,
            'no_info' => $noInfo,
            'offer_lead' => $this->offerLead($conversationId, $leadMarker, $noInfo),
        ]);
    }

    /** Offer the lead form: the assistant flagged intent, or had no answer (when the owner wants that), and no lead was saved here yet. */
    private function offerLead(int $conversationId, bool $marker, bool $noInfo): bool
    {
        if (!$this->settings->bool('leads.enabled', true)) {
            return false;
        }
        if (!$marker && !($noInfo && $this->settings->bool('leads.offer_on_no_info', true))) {
            return false;
        }
        return $this->leads === null || $this->leads->countForConversation($conversationId) === 0;
    }

    /** Always 204, so the endpoint can't be used to probe other conversations. */
    public function feedback(array $input): Response
    {
        $token = is_string($input['conversation'] ?? null) ? $input['conversation'] : '';
        $id = is_int($input['message_id'] ?? null) || (is_string($input['message_id'] ?? null) && ctype_digit($input['message_id']))
            ? (int) $input['message_id'] : 0;
        $value = $input['value'] ?? null;
        if ($id > 0 && in_array($value, ['up', 'down'], true)) {
            $conversation = $this->store->conversation($token);
            if ($conversation !== null) {
                $this->store->feedback((int) $conversation['id'], $id, $value === 'up' ? 1 : -1);
            }
        }
        return Response::noContent();
    }

    /** @param array<string, string|int> $vars */
    public function error(int $status, string $code, string $lang, array $vars = [], ?string $conversation = null): Response
    {
        $body = ['ok' => false, 'error' => $code, 'message' => Messages::get($code, $lang, $vars), 'links' => $this->contactLinks($lang)];
        if ($conversation !== null) {
            $body['conversation'] = $conversation;
        }
        return Response::json($status, $body);
    }

    /** @return list<array{title: string, url: string}> */
    private function contactLinks(string $lang): array
    {
        $links = [];
        $wa = trim((string) $this->settings->get('assistant.whatsapp', ''));
        $url = trim((string) $this->settings->get('assistant.contact_url', ''));
        if ($wa !== '') {
            $links[] = ['title' => Messages::get('whatsapp', $lang), 'url' => $wa];
        }
        if ($url !== '') {
            $links[] = ['title' => Messages::get('contact', $lang), 'url' => $url];
        }
        return $links;
    }
}

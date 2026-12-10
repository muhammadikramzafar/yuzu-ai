# FAQ

## Is it really free?

The software is free (MIT licence). By default the AI comes from the free tiers of Groq,
OpenRouter and Cloudflare Workers AI (and Gemini and SambaNova if you add them). Each has daily
limits (see [keys.md](keys.md)). Yuzu uses them one after another. In the default AI mode,
**Free only**, paid models are never called. You pay only for your own hosting.

## How many chats can it handle on free tiers?

It depends on the providers you add and their current limits. As a guide (limits checked
7 Dec 2026): Groq allows about 1,000 requests a day per model and Yuzu uses two Groq models;
Cloudflare's free allowance is roughly 85 answers a day; OpenRouter's free models allow 50 a
day (1,000 after a one-time credit purchase). A small business site is usually well inside this.
The panel's **Usage** screen shows what you actually use.

## What happens when the free limit runs out?

Yuzu moves to the next provider. When all are busy or used up, visitors see a short "try again
later" message with your WhatsApp or contact link. Limits reset daily.

## Does it make things up?

It is told to answer questions about your business only from your pages and facts, and to say
"I don't have that information" otherwise, with your contact or WhatsApp link. Prices, stock,
permits and returns come only from your facts (the real-estate pack is strict about this). AI
can still be wrong: test it with real questions before going live, and add facts for anything
it gets wrong.

## Which languages does it speak?

English and Arabic, including Gulf dialect and Arabizi (Arabic in Latin letters). It replies in
the visitor's language. An Arabic question can find English pages and the other way round. The
widget switches to right-to-left for Arabic. The admin panel itself is in English.

## Will it answer anything, like a general chatbot?

No. It sticks to your business (the topics you set, plus one optional extra scope). Other
questions get a polite refusal.

## Where is my data? Is it sent to you?

In your own database. Nothing is sent to Yuzu's authors. The chat messages (not visitor IPs and
not lead form details) go to the AI provider that writes the answer. Details: [privacy.md](privacy.md).

## Is it OK under the UAE PDPL or GDPR?

Yuzu gives you the tools: consent, short retention, hashed IPs, encrypted lead details,
export and erasure of one person's data, ready policy text. Whether your use is compliant
depends on your business and how you set it up. See [privacy.md](privacy.md#uae-pdpl-notes) and
ask a qualified adviser if you are unsure.

## Does it work with WooCommerce?

Yes. Every product your shop shows is in the search index with price (AED or your currency),
sale price, stock, attributes and descriptions. It updates when a product is saved.

## Can I use it on a site that isn't WordPress or Laravel?

Yes. The plain-PHP folder works on any site where you can upload files and run PHP 8.1+, even if
the site itself is plain HTML: the chat is one `<script>` tag. Developers can also use the core
library in any PHP app.

## Does it work with Node.js, Python or static hosting only?

Node.js: yes, since 0.3 (Node 22.13+, with Express, Fastify, Next.js or plain `node:http`); see
[install/node.md](install/node.md). Static hosting: use the Cloudflare Workers template
([install/cloudflare.md](install/cloudflare.md)) or Docker ([install/docker.md](install/docker.md)),
or PHP 8.1+ on the same site (or an allowed other origin). Python: no.

## Do I need MySQL?

No. SQLite (a single file) is the default on the plain-PHP folder and in the core. WordPress
uses the WordPress database. MySQL needs 5.7.9+ or MariaDB 10.2.2+.

## Can I change how it looks?

The colour, position, name, greeting and starter questions are in the panel. The widget runs in
a Shadow DOM, so your theme's CSS doesn't change it (and it doesn't change your theme).

## Can I put the chat on a page instead of a floating button?

Yes: `data-inline="#chat"` on the script tag (or `<x-yuzu inline="#chat" />` on Laravel) puts the
full chat inside that element. Give the element a height. See
[packages/widget/README.md](../packages/widget/README.md).

## How do leads reach me?

By email (one address), and optionally a signed webhook (e.g. to a CRM or Zapier-style tool). On
WordPress there is the `yuzu_ai_new_lead` action, on Laravel the `LeadCreated` event. All leads
are also on the panel's **Leads** screen with CSV export.

## Is there anything for online shops?

Yes. The **Online shop** pack (`ecommerce`) is made for UAE shops: delivery across the emirates,
cash on delivery, returns, Tabby and Tamara, VAT. It never claims to see orders and never asks for
card details. On WooCommerce it is chosen on activation, and the plugin adds your shop's delivery
zones, payment methods and policy pages as store facts. See
[configuration](configuration.md#business-packs-pack).

## Can I use paid models like GPT or Claude?

Yes, since 0.2. Yuzu can use OpenAI, Anthropic Claude, Mistral, DeepSeek, xAI, Azure OpenAI and
others with your own key, billed to your own account. They are off until you choose a paid AI mode
and set a monthly budget. See [AI providers](providers.md).

## Will Yuzu ever charge me?

Yuzu itself never charges you. AI providers can, but only on your own accounts, and only when
**you** turn paid AI on:

- The default AI mode is **Free only**: paid models are never called, even if a paid key is saved.
- A paid mode needs a monthly budget above 0 and a ticked confirmation.
- Testing a key never makes a paid call.
- A free plan provider (Groq, Cloudflare, Gemini, SambaNova) can bill you if you upgrade that
  account. Then set its plan to **Paid plan** in Yuzu so the budget counts it.
- The site's code can lock Yuzu to free models for good: `allow_paid => false` (see
  [configuration](configuration.md#allow_paid-changed-in-v02)).

## How much does paid AI cost?

It depends on the model. With most of the recommended models, one answer costs about US$0.00017
to US$0.00165 by Yuzu's estimate (prices checked 8 Dec 2026), so 1,000 answers cost about US$0.17
to US$1.65. Bigger models cost more: Kimi K3 is about US$0.018 an answer. The panel shows an estimate per
answer next to each model, and each provider's price is in [providers.md](providers.md#summary).

## What stops paid AI from running up a big bill?

- **A monthly budget.** Before each paid call Yuzu sets aside the most it could cost. If that
  doesn't fit, the call isn't made.
- **Warnings.** One email at 80% of the budget, and one when paid AI pauses at 100%.
- **The pause.** At 100%, paid AI stops until the 1st of the next month (UTC) or until you raise
  the budget. In *Free first* and *Paid first* the free models keep answering.
- **Your provider's own limit.** Yuzu's costs are estimates, so also set a monthly spending limit
  in each provider's dashboard. That is the real safety net.

## Why are Yuzu's costs different from my provider's bill?

Yuzu estimates each call from the model's listed price and the token counts. When a provider
doesn't send token counts, Yuzu estimates them from the text length, on the high side. Prices also
change, and some providers charge less at some times (DeepSeek off-peak) or route to cheaper hosts
(Hugging Face). Yuzu's estimate is meant to err high. The provider's bill is what counts.

## Where do I report bugs?

Reach the author through [muhammadikram.dev](https://muhammadikram.dev). Security problems: see
[SECURITY.md](../SECURITY.md).

## How do I update?

- **WordPress:** upload the new plugin zip (Plugins → Add New → Upload, replace the current version).
- **Laravel:** `composer update yuzu-ai/laravel yuzu-ai/core`, then `php artisan yuzu:install`.
- **Plain PHP:** upload the new `yuzu` folder over the old one; `config.php` and data are kept.

Tables are upgraded automatically. Read the [CHANGELOG](../CHANGELOG.md) first.

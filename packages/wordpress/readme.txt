=== Yuzu AI ===
Contributors: mikramzafar
Tags: ai chatbot, chat, arabic, woocommerce, whatsapp
Requires at least: 6.5
Tested up to: 7.2
Requires PHP: 8.1
Stable tag: 0.3.1
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Free Arabic and English AI chat assistant: answers from your own pages and WooCommerce products and hands leads to WhatsApp.

== Description ==

Yuzu answers your visitors' questions from your own website: your pages, the facts you write, and — with WooCommerce — your products with their real prices and stock. It replies in the visitor's language (English, Arabic, Gulf dialect, Arabizi), switches to right-to-left for Arabic, and never makes up prices or promises: when it doesn't know, it says so and points to your WhatsApp or contact page.

* **Free to run.** Uses the free tiers of Groq, OpenRouter and Cloudflare Workers AI, one after another. Paid models are blocked unless you turn them on.
* **WooCommerce aware.** Every published product is in the assistant's search index: price with currency, sale price, stock, SKU, categories, tags and attributes (bedrooms, size, colour…). Hidden, private and password-protected products are left out. Changes are picked up when a product is saved.
* **Turns chats into leads.** A short form (UAE phone numbers checked, consent recorded) appears when a visitor wants a callback; you get an email and WhatsApp hand-off opens with a summary and a reference.
* **Private by design.** Keys stay on your server, encrypted. Visitor IPs are stored only as keyed hashes. Chats are deleted after 30 days (you choose). Works with Tools → Export / Erase Personal Data.
* **No external service of ours.** Everything runs inside your WordPress. Only the AI provider whose key you add sees the chat messages (see "External services" below). The plugin never contacts its author.
* **Opt-in credit.** The small "Powered by Yuzu AI" line under the chat is off by default; you can switch it on under Assistant.

The assistant is set up in its own panel (Yuzu AI in the admin menu): paste a free key, check the texts, and it's live.

== Installation ==

1. Upload the `yuzu-ai` folder to `/wp-content/plugins/` (or upload the zip in Plugins → Add New → Upload Plugin) and activate it.
2. Open **Yuzu AI** in the admin menu.
3. Under **AI keys**, get a free key (the sign-up link is on each card, e.g. console.groq.com), paste it and press **Test**.
4. Under **Assistant**, check the business name, greeting, WhatsApp number and lead e-mail. They start from your WordPress settings.
5. The widget appears on every page of the site. Under **Knowledge → Pages** you can crawl the site right away; it is also re-read weekly.

Optional, in `wp-config.php`:

`define( 'YUZU_SECRET', '64 random hex characters' );` — keep the encryption secret out of the database. Set it before you save any keys, or copy the existing value of the `yuzu_ai_secret` option.

== Frequently Asked Questions ==

= Is it really free? =

Yes. The plugin is free software (GPLv2 or later), and it uses the free tiers of Groq, OpenRouter and Cloudflare Workers AI. Each has daily limits; when one is busy, the next answers. Paid models stay off unless you switch them on.

= Where is my data stored? =

In your own WordPress database, in tables named `wp_yuzu_*` (your table prefix + `yuzu_`). API keys and lead details are encrypted. Nothing is sent to us. The chat messages (not IP addresses) are sent to the AI provider that writes the answer; see "External services".

= What about privacy laws (UAE PDPL, GDPR)? =

Chats are kept for 30 days by default, leads for 365 days, and a daily job deletes older ones. Visitors can delete their chat from the chat menu. The panel's Privacy page finds, exports or erases one person's data, and WordPress's own Export / Erase Personal Data tools include Yuzu's leads and chats. Suggested privacy-policy text (English and Arabic) is added to Settings → Privacy → Policy guide.

= Does it work with page caching plugins? =

Yes. The chat API sends no-store headers and tells WP Super Cache, W3 Total Cache, WP Rocket and LiteSpeed Cache not to store it. The widget script is a static file and may be cached.

= Which products does it know about? =

Published products that your shop shows: not hidden from the catalog, not private, not password-protected, and not out of stock if your shop hides out-of-stock items. Use **Yuzu AI → Plugin settings → Sync products now** after bulk changes.

= My site is behind Cloudflare or another proxy. Does the rate limit still work? =

The chat limits (questions per visitor per hour and per day) count by IP address, and WordPress sees the proxy's address unless the proxy passes the visitor's own. Behind Cloudflare, either restore the visitor IP on the server (for example with Cloudflare's mod_remoteip setup) or return it through the `yuzu_ai_client_ip` filter, e.g. from `$_SERVER['HTTP_CF_CONNECTING_IP']`. Do this only if your server can't be reached around the proxy, as the header could otherwise be forged.

= What happens when I delete the plugin? =

Your data stays, so you can reinstall without losing anything — unless you tick "Also delete all Yuzu data" in Yuzu AI → Plugin settings first.

= Can developers change things? =

Filters: `yuzu_ai_http_reject_unsafe_urls`, `yuzu_ai_config` (settings fixed in code; shown read-only in the panel), `yuzu_ai_keys`, `yuzu_ai_show_widget`, `yuzu_ai_index_product`, `yuzu_ai_product_document`, `yuzu_ai_crawler_options`, `yuzu_ai_client_ip`, `yuzu_ai_capability`, `yuzu_ai_store_fact_pages`, `yuzu_ai_store_facts`, `yuzu_ai_visitor_country`, `yuzu_ai_initial_settings`, `yuzu_ai_lock_site_url`. Action: `yuzu_ai_new_lead`. WP-CLI: `wp yuzu status|install|sync-products|crawl|cleanup`.

== External services ==

Yuzu AI contacts the services below, and only these. **The plugin itself never "calls home":** it sends nothing to its author, has no telemetry, no update check of its own and no license server. Every service is off until the site owner sets it up. Visitors' IP addresses and cookies are never sent to any of them.

= AI providers (the chat answers) =

What is sent, and when: when a visitor sends a chat message, the plugin sends that message, the most recent turns of that conversation, and facts about your site (your business name and description, matching excerpts of your own pages, WooCommerce product data such as name, price and stock, your opening hours and the rules set in the panel) to the AI provider that writes the reply. The same kind of request, with a short test text, is sent when you press **Test** on a key, and a model list is requested from the provider (no visitor data) when you refresh models. Nothing is sent to a provider until the owner adds that provider's API key in the panel (Yuzu AI > AI keys); the free tiers are used first, and paid models only when the owner turns them on. Visitor IP addresses and cookies are not sent. Each provider's own terms and privacy policy apply to the data it receives; its data note below comes from Yuzu's provider list (core/resources/providers.json in the plugin, checked 7 Dec 2026).

Free-tier providers (a free key is enough):

* Groq (api.groq.com): [terms](https://groq.com/terms-of-use), [privacy](https://groq.com/privacy-policy). Inputs and outputs are not retained by default.
* OpenRouter (openrouter.ai): [terms](https://openrouter.ai/terms), [privacy](https://openrouter.ai/privacy). Requests are passed on to the model's provider; some free providers may log prompts.
* Cloudflare Workers AI (api.cloudflare.com): [terms](https://www.cloudflare.com/service-specific-terms-developer-platform/), [privacy](https://www.cloudflare.com/privacypolicy/). Cloudflare does not use Workers AI inputs to train models.
* Google Gemini (generativelanguage.googleapis.com): [terms](https://ai.google.dev/gemini-api/terms), [privacy](https://policies.google.com/privacy). Free-tier prompts and answers may be reviewed by humans and used to improve Google's products. See the Gemini note below.
* SambaNova Cloud (api.sambanova.ai): [terms](https://sambanova.ai/cloud-end-user-license-agreement), [privacy](https://sambanova.ai/privacy-policy). Customer content is used only to provide the service.

Paid providers (only when the owner adds a key and allows paid models):

* OpenAI (api.openai.com): [terms](https://openai.com/policies/business-terms/), [privacy](https://openai.com/policies/privacy-policy/). API data is not used for training by default; may be kept up to 30 days for abuse monitoring.
* Anthropic Claude (api.anthropic.com): [terms](https://www.anthropic.com/legal/commercial-terms), [privacy](https://www.anthropic.com/legal/privacy). Not used for training by default.
* Mistral (api.mistral.ai): [terms and privacy](https://mistral.ai/terms). Pay-as-you-go data may be used to train models unless you opt out in Mistral's console.
* DeepSeek (api.deepseek.com): [terms](https://cdn.deepseek.com/policies/en-US/deepseek-terms-of-use.html), [privacy](https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html). Data is processed and stored in China.
* xAI Grok (api.x.ai): [terms](https://x.ai/legal/terms-of-service-enterprise), [privacy](https://x.ai/legal/privacy-policy).
* Cerebras (api.cerebras.ai): [terms](https://www.cerebras.ai/terms-of-service), [privacy](https://www.cerebras.ai/privacy-policy).
* Together AI (api.together.xyz): [terms](https://www.together.ai/terms-of-service), [privacy](https://www.together.ai/privacy).
* Fireworks AI (api.fireworks.ai): [terms](https://fireworks.ai/terms-of-service), [privacy](https://fireworks.ai/privacy-policy).
* Perplexity (api.perplexity.ai): [terms](https://www.perplexity.ai/hub/legal/perplexity-api-terms-of-service), [privacy](https://www.perplexity.ai/hub/legal/privacy-policy).
* Cohere (api.cohere.ai): [terms and data usage](https://cohere.com/data-usage-policy), [privacy](https://cohere.com/privacy).
* Alibaba Cloud Qwen (dashscope-intl.aliyuncs.com): [data retention policy](https://www.alibabacloud.com/help/en/model-studio/data-retention-policy), [privacy](https://www.alibabacloud.com/help/en/legal/latest/alibaba-cloud-international-website-privacy-policy). Data is stored in Singapore; a Global deployment may process it in mainland China.
* Moonshot AI Kimi (api.moonshot.ai): [terms](https://platform.kimi.ai/docs/agreement/modeluse.md), [privacy](https://platform.kimi.ai/docs/agreement/userprivacy). Content may be used to improve Moonshot's services under the default terms.
* Hugging Face Inference Providers (router.huggingface.co): [terms](https://huggingface.co/terms-of-service), [privacy](https://huggingface.co/privacy). Requests are routed to third-party inference providers whose own policies apply.
* Azure OpenAI (the endpoint you enter, *.openai.azure.com): [data and privacy](https://learn.microsoft.com/legal/cognitive-services/openai/data-privacy), [Microsoft privacy statement](https://privacy.microsoft.com/privacystatement). Runs in the Azure region you chose.
* Custom endpoint: any OpenAI-compatible address the owner types in (for example a model on their own server). The data goes wherever the owner points it, so that service's own terms apply. Private and local addresses are refused unless the owner allows them in code.

The panel shows `https://llm.example.com/v1/` (custom endpoint) and `https://my-resource.openai.azure.com` (Azure OpenAI) only as grey placeholder examples in empty fields. They are not services: the plugin never contacts them.

Gemini note: Google's terms do not allow the Gemini free tier for apps used by people in the EEA, the UK or Switzerland. On the free plan Yuzu therefore asks Gemini only for visitors whose country is known and outside those regions. The country is read for that one request (from a source the site owner provides through the `yuzu_ai_visitor_country` filter, such as Cloudflare's country header), is used only to choose the provider, is not stored and is not sent to any AI provider. Without a known country, Gemini's free tier is skipped.

= Your own website (the crawler) =

When the owner presses **Crawl** (or the weekly re-crawl runs), the plugin fetches the pages of the site's own address (home page, sitemap, robots.txt and linked pages on the same host) with HTTP requests, to build the assistant's search index. The requests carry the user agent "YuzuBot" and no visitor data. It respects robots.txt and noindex. This service is the owner's own website; there is no third party.

= WhatsApp links (wa.me) =

If the owner enters a WhatsApp number, the chat shows buttons that open a `https://wa.me/<number>?text=...` link. The plugin does not contact WhatsApp: the link opens only when the visitor clicks it, and then the prefilled text (a short summary of the chat and a reference) is sent to WhatsApp by the visitor's own browser or app. WhatsApp's [terms](https://www.whatsapp.com/legal/terms-of-service) and [privacy policy](https://www.whatsapp.com/legal/privacy-policy) apply.

= Lead email (your site's mail) =

When a visitor leaves their details, the plugin emails them to the address the owner set (by default the site's admin email) with WordPress's own `wp_mail()`. This uses whatever mail service the site is configured with (the web host's mail, or an SMTP or email plugin); Yuzu itself does not contact any mail provider.

= Optional webhook (owner configured) =

If the owner enters a webhook address (in the Yuzu panel, under the lead settings), each new lead is sent there as a signed HTTPS POST: lead details (name, phone, email, message, the page it came from and the language) and a delivery id. Nothing is sent until the owner sets an address. The receiving service is chosen by the owner and its own terms and privacy policy apply. Private and local addresses are refused.

== Screenshots ==

1. The chat widget answering a cash on delivery question on the shop.
2. A product answer with the price and a link to the product page.
3. A conversation in Arabic, shown right to left.
4. The lead form that visitors can fill in to ask for a call.
5. The Yuzu overview panel inside wp-admin.
6. The AI mode screen, where you choose free or paid AI.

== Changelog ==

= 0.3.1 =
* Changes from the WordPress.org review: every request value (headers, method, IP address, query and JSON body) is unslashed and sanitized with WordPress functions before use; the admin panel's script and style are enqueued only on its own screen, with no inline script; tables use the site's own character set and collation; database errors are read without touching the database handle.
* Uninstall removes everything it should when "Also delete all Yuzu data" is ticked.
* The chat rate limit now counts in one database step, so requests arriving together can't pass it together.
* Chat window: Yuzu logo on the header and the chat button, the page dims behind the open chat, and on phones the chat opens as a full sheet.
* Readme: a FAQ on rate limits behind Cloudflare or another proxy, and the full list of filters.

= 0.3.0 =
* Fixed: an admin search for a chat by its short code (for example YZZF for YZ-YZZF) now finds codes that start with YZ.
* Search results with exactly equal scores now come in a fixed order. The crawler identifies itself as YuzuBot/0.3.
* The same release adds a Node.js version of Yuzu (Node.js, Cloudflare Workers and Docker); nothing changes in the plugin's behaviour.

= 0.2.0 =
* Meant for the WordPress.org directory: licence is GPLv2 or later, outgoing requests use the WordPress HTTP API, the "Powered by Yuzu AI" line is off by default, and the readme lists every external service. The widget and admin scripts ship unminified.
* Optional paid AI providers (OpenAI, Claude and more) with a monthly budget, Gemini free tier for visitors outside the EEA/UK/CH, e-commerce pack with WooCommerce store facts, provider gallery and AI mode page in the panel.

= 0.1.0 =
* First release: chat widget, admin panel, site crawl, WooCommerce product index, leads, privacy tools.

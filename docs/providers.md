# AI providers

Yuzu can use 20 AI services: five with a free plan and fifteen that bill your own account,
including a custom endpoint for any OpenAI-compatible server. This page lists each one: what it
costs, where to get a key, which model to pick, and what the provider does with your visitors'
messages.

Everything here comes from Yuzu's provider list (`spec/providers.json`). **Free limits were checked
on 7 Dec 2026 and prices on 8 Dec 2026.** Providers change their plans, prices and terms without
notice. The provider's own pages (linked below) and your bill are always the final word.

You don't need any paid provider. The free ones are enough for most small sites: see
[Free AI keys](keys.md) to start.

## How paid AI works

### The AI mode

Paid providers are never called until you choose a paid **AI mode** in the panel (**AI mode**
screen). A paid key on its own costs nothing.

| AI mode | What happens |
|---|---|
| **Free only** (default) | Paid providers are saved but never called. Yuzu works exactly as v0.1. |
| **Free first, paid as backup** | Free models answer first. A paid model answers only when every free one is busy, resting or at its daily limit. |
| **Paid first, free as backup** | Paid models answer first. Free models take over when a paid one fails or the budget is used up. Small helper calls (translating a question for search, the WhatsApp summary) still try free models first. |
| **Paid only** | Only paid models answer. When the budget is used up, visitors see the busy message. |

Inside each group (free and paid), Yuzu tries models in the order you set under **AI order** on
the same screen. Drag them, or use the **Move up** and **Move down** buttons.

The daily cap per model (`limits.per_provider_day`, 900 answers) applies to free models only. Paid
models are limited by the budget instead.

### The monthly budget and the confirmation

To pick a paid mode you must:

1. set a **monthly budget** in US dollars (above 0, up to 10,000). The panel also shows it in AED.
2. tick the box "I understand that paid AI is billed to my own provider accounts, that Yuzu's
   costs are estimates, and that Yuzu stops paid AI when its estimate reaches US$<n> this month
   (UTC)."

You tick the box again when you raise the budget above the amount you last confirmed. Lowering the
budget, or switching between the three paid modes, needs no new tick. Going back to **Free only**
clears the confirmation.

The budget month is the **calendar month in UTC**. It starts at 00:00 UTC on the 1st, which is
04:00 in Dubai. Yuzu uses UTC because the providers bill and show usage by UTC day and month, so
Yuzu's figures line up with their dashboards.

Before each paid call, Yuzu sets aside the most that call could cost (the question and context,
plus a full-length answer). If that doesn't fit in what is left of the budget, the call isn't made.
Two visitors chatting at the same moment can't push spending past the budget by more than a
fraction of one answer.

### Warnings at 80% and the pause at 100%

- **At 80%** of the budget, Yuzu sends one email that month and the panel shows a warning banner.
- **When the budget is used up**, Yuzu pauses paid AI for the rest of the month, sends one email,
  and the panel shows a red banner. In **Free first** and **Paid first**, the free models keep
  answering. In **Paid only**, visitors see the usual busy message.
- Paid AI starts again on the 1st of the next month (UTC), or as soon as you raise the budget.

The emails go to **Email for budget warnings** (`ai.budget.notify_email`). If that is empty they go
to the lead email (`leads.notify_email`). If both are empty, the warnings show in the panel only.

Visitors never see the budget or which provider answered.

### Costs are estimates: also set a limit at each provider

Yuzu's costs are its own estimate, from each model's price per million tokens. When a provider
doesn't report token counts, Yuzu estimates them from the text length and errs on the high side.
The usage screen marks those rows as estimated. The provider's bill is what counts.

So, for every paid provider you use, **also set a monthly spending limit (or a prepaid credit
limit) in that provider's own dashboard.** That is the real safety net: the provider then stops
charging even if something goes wrong in Yuzu.

### Testing a key never costs anything

The **Test** button never makes a paid call:

- For a free model on a free plan, Yuzu sends one tiny question to the free model.
- For every paid provider, a provider on its paid plan, and Gemini's free tier, Yuzu only reads
  the provider's list of models. If the list loads, the key works.
- Qwen has no list to read, so its key can't be checked without a paid call. Yuzu says so and
  doesn't make one. The first real answer checks the key.

### Adding a paid model

1. **AI providers:** open the provider's card, follow **Get a key**, paste the key and press
   **Test**.
2. Press **Choose models**. The list shows each model's price per million tokens, an estimate per
   answer, and a **Recommended** badge. Press **Add to AI order**.
3. **AI mode:** choose a paid mode, set the budget, tick the box and save.

The "per answer" estimate in the panel and on this page assumes about 3,500 tokens in (your facts,
page text, history and instructions) and 500 tokens out (a typical answer). Real answers are often
smaller.

## Summary

| Provider | Free or paid | Recommended model | Price per 1M tokens, in / out (US$) | About per answer (US$) |
|---|---|---|---|---|
| [Groq](#groq) | Free plan or paid plan | GPT-OSS 20B | 0.17 / 0.36 on the paid plan | 0.000775 (free on the free plan) |
| [OpenRouter](#openrouter) | Free models and paid models | Nemotron 3 Ultra (free), GPT-5 nano (paid) | 0.05 / 0.40 | 0.000375 |
| [Cloudflare Workers AI](#cloudflare-workers-ai) | Free plan or paid plan | GPT-OSS 120B | 0.35 / 0.75 on the paid plan | 0.0016 (free on the free plan) |
| [Google Gemini](#google-gemini) | Free plan or paid plan | Gemini 3.5 Flash-Lite (free), Gemini 3.1 Flash-Lite (paid) | 0.25 / 1.50 (paid) | 0.001625 |
| [SambaNova Cloud](#sambanova-cloud) | Free plan or paid plan | GPT-OSS 120B | 0.22 / 0.59 on the paid plan | 0.001065 (free on the free plan) |
| [OpenAI](#openai) | Paid | GPT-5 nano | 0.05 / 0.40 | 0.000375 |
| [Anthropic Claude](#anthropic-claude) | Paid | Claude Haiku 5.5 | 0.10 / 0.50 | 0.0006 |
| [Mistral](#mistral) | Paid | Mistral Small | 0.15 / 0.60 | 0.000825 |
| [DeepSeek](#deepseek) | Paid | DeepSeek Flash | 0.30 / 1.20 (peak) | 0.00165 |
| [xAI Grok](#xai-grok) | Paid | Grok 4.1 Fast | 0.20 / 0.50 | 0.00095 |
| [Cerebras](#cerebras) | Paid | GPT-OSS 120B | 0.35 / 0.75 | 0.0016 |
| [Together AI](#together-ai) | Paid | GPT-OSS 120B | 0.15 / 0.60 | 0.000825 |
| [Fireworks AI](#fireworks-ai) | Paid | Nemotron Lightning 3.5 30B | 0.05 / 0.20 | 0.000275 |
| [Perplexity](#perplexity) | Paid | GPT-6 Luna (via Perplexity) | 0.10 / 0.50 | 0.0006 |
| [Cohere](#cohere) | Paid | Command R7B | 0.0375 / 0.15 | 0.000207 |
| [Alibaba Cloud Qwen](#alibaba-cloud-qwen) | Paid | Qwen 3.7 Flash | 0.03 / 0.13 | 0.00017 |
| [Moonshot AI Kimi](#moonshot-ai-kimi) | Paid | Kimi K3 | 3.00 / 15.00 | 0.018 |
| [Hugging Face Inference Providers](#hugging-face-inference-providers) | Paid | GPT-OSS 20B | 0.17 / 0.36 (highest) | 0.000775 |
| [Azure OpenAI](#azure-openai) | Paid | your own deployment | you enter it | depends on your price |
| [Custom endpoint](#custom-endpoint) | Paid, or free when self-hosted | your own model | you enter it | depends on your price |

For scale: at about US$0.000375 an answer, 1,000 answers cost about US$0.38.

### "Free plan or paid plan" providers

Groq, Cloudflare, Gemini and SambaNova use the same kind of key for their free plan and their paid
plan. Yuzu can't see which plan your account is on, so you tell it: on the provider's card, set
**My account is on: Free plan / Paid plan**.

- **Free plan** (default): only the models Yuzu knows to be free are used, at no cost. Any other
  model is skipped.
- **Paid plan:** every model of that provider counts as paid. It is priced, counted against the
  budget, and only used in a paid AI mode.

If you add a payment method or turn on billing at one of these providers, switch it to **Paid plan**
in Yuzu. Otherwise Yuzu's budget won't count calls that your provider bills.

### Keys from the server

Each key can also come from an environment variable or the host config instead of the panel (see
[configuration](configuration.md#ai-keys)). The variable names are listed in each section below.
The pattern is `YUZU_<PROVIDER>_<FIELD>`.

---

## Free plans

### Groq

- **Free or paid:** free plan or paid plan on the same key type (set the plan in Yuzu).
- **Get a key:** <https://console.groq.com/keys>. Keys start with `gsk_`.
- **Recommended model:** `openai/gpt-oss-20b` (GPT-OSS 20B) on both plans. Also listed:
  `openai/gpt-oss-120b`.
- **Free limits:** per model, about 30 requests/min, 1,000 requests/day and 8,000 tokens/min
  (gpt-oss models). See <https://console.groq.com/docs/rate-limits>.
- **Price on the paid plan:** GPT-OSS 20B US$0.17 in / US$0.36 out per 1M tokens, about US$0.000775
  per answer. GPT-OSS 120B US$0.33 / US$0.71. Source: <https://console.groq.com/docs/models>,
  checked 8 Dec 2026.
- **Data use:** API inputs and outputs are not retained by default. Terms:
  <https://groq.com/terms-of-use>.
- **Environment variable:** `YUZU_GROQ_KEY`.

Step-by-step sign-up: [keys.md](keys.md#groq-start-here).

### OpenRouter

- **Free or paid:** both. Models ending in `:free` are free; every other model is paid and billed to
  your OpenRouter credits.
- **Get a key:** <https://openrouter.ai/settings/keys>. Keys start with `sk-or-`.
- **Recommended model:** free: `nvidia/nemotron-3-ultra-550b-a55b:free` (Nemotron 3 Ultra, with
  two other free models as fallback). Paid: `openai/gpt-5-nano` (GPT-5 nano via OpenRouter).
- **Free limits:** `:free` models allow 20 requests/min and 50 requests/day, or 1,000/day once 10
  credits were ever bought. Free models are often busy upstream. See
  <https://openrouter.ai/docs/api-reference/limits>.
- **Price:** GPT-5 nano US$0.05 in / US$0.40 out per 1M tokens, about US$0.000375 per answer.
  Source: <https://openrouter.ai/models>, checked 8 Dec 2026.
- **Data use:** requests are passed to the model's provider; some free providers may log prompts.
  Terms: <https://openrouter.ai/terms>.
- **Environment variable:** `YUZU_OPENROUTER_KEY`.

Notes:

- When the model list loads, Yuzu uses OpenRouter's live price for paid models instead of the
  figure above.
- Every paid OpenRouter request carries a price cap equal to that price, so OpenRouter can't route
  it to a more expensive host.
- The free model is only sent under strict rules so it can never turn into a paid one: see
  [the free-only guard](keys.md#the-free-only-guard).

### Cloudflare Workers AI

- **Free or paid:** free plan or paid Workers plan on the same token (set the plan in Yuzu).
- **Get a key:** <https://dash.cloudflare.com/profile/api-tokens>. You need your 32-character
  account ID and an API token with the permission **Account > Workers AI > Read**.
- **Recommended model:** `@cf/openai/gpt-oss-120b` (GPT-OSS 120B) on both plans. Also listed:
  `@cf/openai/gpt-oss-20b`.
- **Free limits:** 10,000 neurons/day per account (resets 00:00 UTC), roughly 85 Yuzu answers with
  GPT-OSS 120B. See <https://developers.cloudflare.com/workers-ai/platform/pricing/>.
- **Price on the paid plan:** GPT-OSS 120B US$0.35 in / US$0.75 out per 1M tokens, about US$0.0016
  per answer. GPT-OSS 20B US$0.20 / US$0.30. Source:
  <https://developers.cloudflare.com/workers-ai/platform/pricing/>, checked 8 Dec 2026.
- **Data use:** Cloudflare does not use Workers AI inputs to train models. Terms:
  <https://www.cloudflare.com/service-specific-terms-developer-platform/>.
- **Environment variables:** `YUZU_CLOUDFLARE_ACCOUNT`, `YUZU_CLOUDFLARE_KEY`.

On the paid Workers plan, use above the free allowance is billed. If your account is on that plan,
set Cloudflare to **Paid plan** in Yuzu. Step-by-step: [keys.md](keys.md#cloudflare-workers-ai).

### Google Gemini

- **Free or paid:** free tier or paid tier on the same key type (set the plan in Yuzu). A key from a
  Google project with billing on is billed for every call: use **Paid plan** then.
- **Get a key:** <https://aistudio.google.com/apikey>.
- **Recommended model:** free: `gemini-3.5-flash-lite` (Gemini 3.5 Flash-Lite). Paid:
  `gemini-3.1-flash-lite` (Gemini 3.1 Flash-Lite).
- **Free limits:** per model, per project. See <https://ai.google.dev/gemini-api/docs/rate-limits>.
- **Price on the paid tier:** Gemini 3.1 Flash-Lite US$0.25 in / US$1.50 out per 1M tokens, about
  US$0.001625 per answer. Gemini 3.5 Flash-Lite US$0.30 / US$2.50. Source:
  <https://ai.google.dev/gemini-api/docs/pricing>, checked 8 Dec 2026.
- **Data use:** free-tier prompts and answers may be reviewed by humans and used to improve
  Google's products. Paid-tier data is not used that way. Terms: <https://ai.google.dev/gemini-api/terms>.
- **Environment variable:** `YUZU_GEMINI_KEY`.

**The free tier is only for visitors outside the EEA, the UK and Switzerland.** Google's terms don't
allow the free tier for apps used by people in those regions. So on the free plan, Yuzu uses Gemini
only for a visitor whose country is **known** and is outside them. For everyone else (including
visitors whose country is unknown) Yuzu skips Gemini and asks the next model.

Yuzu needs a trusted source for the visitor's country. Without one, Gemini's free tier is never
used. See [Visitor country](configuration.md#visitor-country-geo) for each platform. On the paid
plan there is no region limit.

Gemini isn't in the default AI order. Add it with **Choose models** after a passing **Test**. The
**Test** for Gemini's free tier only reads the model list.

### SambaNova Cloud

- **Free or paid:** free plan or paid Developer tier on the same key type (set the plan in Yuzu).
- **Get a key:** <https://cloud.sambanova.ai/apis>.
- **Recommended model:** `gpt-oss-120b` (GPT-OSS 120B) on both plans. Also free:
  `gemma-4-31B-it` (Gemma 4 31B). `MiniMax-M3.1-Flash` is paid only.
- **Free limits:** while no payment method is linked: 20 requests/min, 20 requests/day and 200,000
  tokens/day per model (gpt-oss-120b, gemma-4-31B-it). See
  <https://docs.sambanova.ai/docs/en/models/rate-limits.md>.
- **Price on the paid plan:** GPT-OSS 120B US$0.22 in / US$0.59 out per 1M tokens, about
  US$0.001065 per answer. Gemma 4 31B US$0.38 / US$1.15, MiniMax M3.1 Flash US$0.30 / US$1.20.
  Source: <https://cloud.sambanova.ai/plans/pricing>, checked 8 Dec 2026.
- **Data use:** customer content is used only to provide the service, not for other purposes; no
  retention period is published. Terms: <https://sambanova.ai/cloud-end-user-license-agreement>.
- **Environment variable:** `YUZU_SAMBANOVA_KEY`.

Notes:

- **SambaNova's models are "Preview".** SambaNova labels them for evaluation, and they may be removed
  at short notice. Don't rely on SambaNova alone: keep another provider in the AI order.
- The 20 requests a day make it a small backup, not a main provider.
- Linking a payment method moves the account to the billed Developer tier. Then set SambaNova to
  **Paid plan** in Yuzu.

---

## Paid providers

Every model of these providers is billed to your own account. They are used only in a paid AI
mode, with a budget.

### OpenAI

- **Free or paid:** paid. Billed to your OpenAI account.
- **Get a key:** <https://platform.openai.com/api-keys>. Keys start with `sk-`.
- **Recommended model:** `gpt-5-nano` (GPT-5 nano).
- **Price:** GPT-5 nano US$0.05 in / US$0.40 out per 1M tokens, about US$0.000375 per answer. Also
  listed: GPT-4o mini US$0.15 / US$0.60, GPT-5 mini US$0.25 / US$2.00, GPT-4.1 mini US$0.40 /
  US$1.60. Source: <https://developers.openai.com/api/docs/pricing>, checked 8 Dec 2026.
- **Data use:** API data is not used for training by default; it may be kept up to 30 days for
  abuse monitoring. Terms: <https://openai.com/policies/business-terms/>.
- **Environment variable:** `YUZU_OPENAI_KEY`.

### Anthropic Claude

- **Free or paid:** paid. Billed to your Anthropic account.
- **Get a key:** <https://platform.claude.com/settings/keys>. Keys start with `sk-ant-`.
- **Recommended model:** `claude-haiku-5-5` (Claude Haiku 5.5).
- **Price:** Claude Haiku 5.5 US$0.10 in / US$0.50 out per 1M tokens (for prompts up to 100,000
  tokens; Yuzu prompts are far below that), about US$0.0006 per answer. Also listed: Claude Sonnet
  5.5 US$2.00 / US$10.00, Claude Haiku 4.5 US$1.00 / US$5.00. Source:
  <https://platform.claude.com/docs/en/about-claude/pricing>, checked 8 Dec 2026.
- **Data use:** API data is not used for training by default and is deleted after a limited period
  (see the terms). Terms: <https://www.anthropic.com/legal/commercial-terms>.
- **Environment variable:** `YUZU_ANTHROPIC_KEY`.

### Mistral

- **Free or paid:** paid. Billed to your Mistral account. Mistral's free mode has no API use (API
  requests fail), so Yuzu treats Mistral as paid.
- **Get a key:** <https://console.mistral.ai/api-keys>.
- **Recommended model:** `mistral-small-latest` (Mistral Small).
- **Price:** Mistral Small US$0.15 in / US$0.60 out per 1M tokens, about US$0.000825 per answer.
  Also listed: Ministral 8B US$0.15 / US$0.15, Mistral Large US$0.70 / US$2.10 (Mistral's pages
  disagree; the higher figure is listed). Source: <https://docs.mistral.ai/inference/pricing>,
  checked 8 Dec 2026.
- **Data use:** EU company. Pay-as-you-go data may be used to train models unless you opt out in
  the console. Terms: <https://mistral.ai/terms>.
- **Environment variable:** `YUZU_MISTRAL_KEY`.

A `-latest` model name can move to a newer model with a different price. Check the price list when
Mistral announces a new version.

### DeepSeek

- **Free or paid:** paid. Billed to your DeepSeek account.
- **Get a key:** <https://platform.deepseek.com/api_keys>. Keys start with `sk-`.
- **Recommended model:** `deepseek-flash` (DeepSeek Flash).
- **Price:** DeepSeek Flash US$0.30 in / US$1.20 out per 1M tokens, about US$0.00165 per answer.
  Also listed: DeepSeek V4 Pro US$1.32 / US$3.96. These are peak prices (01:00 to 04:00 and 06:00
  to 10:00 UTC on weekdays). Off-peak is half, but Yuzu always counts the peak price. Source:
  <https://api-docs.deepseek.com/quick_start/pricing>, checked 8 Dec 2026.
- **Data use:** data is processed and stored in **China**. Terms:
  <https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html>.
- **Environment variable:** `YUZU_DEEPSEEK_KEY`.

**UAE PDPL:** sending visitors' messages to DeepSeek is a transfer of data to China. The UAE PDPL has
rules for sending personal data outside the UAE. Check with your adviser whether you need a legal
basis or a notice before you use DeepSeek. The panel's privacy policy text always says that some
services process data outside the UAE. See
[privacy](privacy.md#uae-pdpl-notes).

### xAI Grok

- **Free or paid:** paid. Billed to your xAI account.
- **Get a key:** <https://console.x.ai/>. Keys start with `xai-`.
- **Recommended model:** `grok-4-1-fast-non-reasoning` (Grok 4.1 Fast).
- **Price:** US$0.20 in / US$0.50 out per 1M tokens, about US$0.00095 per answer. Source:
  <https://docs.x.ai/developers/models/grok-4-1-fast-non-reasoning>, checked 8 Dec 2026. **This
  price could not be checked on xAI's own docs**; check it before relying on it.
- **Data use:** API data is not used for training by default. Terms:
  <https://x.ai/legal/terms-of-service-enterprise>.
- **Environment variable:** `YUZU_XAI_KEY`.

### Cerebras

- **Free or paid:** paid. Billed to your Cerebras account. New accounts get a one-time trial credit
  (needs a payment method, expires after 30 days, not for production), not a lasting free tier, so
  Yuzu treats Cerebras as paid.
- **Get a key:** <https://cloud.cerebras.ai>.
- **Recommended model:** `gpt-oss-120b` (GPT-OSS 120B).
- **Price:** GPT-OSS 120B US$0.35 in / US$0.75 out per 1M tokens, about US$0.0016 per answer. Also
  listed: Qwen 3.8 27B US$0.99 / US$1.49. Source:
  <https://inference-docs.cerebras.ai/models/openai-oss>, checked 8 Dec 2026.
- **Limits:** <https://inference-docs.cerebras.ai/support/rate-limits>.
- **Data use:** Cerebras says it does not retain inputs and outputs of its inference service.
  Privacy policy: <https://www.cerebras.ai/privacy-policy>.
- **Environment variable:** `YUZU_CEREBRAS_KEY`.

### Together AI

- **Free or paid:** paid. Billed to your Together AI account.
- **Get a key:** sign up at <https://www.together.ai/> and create a key in your account.
- **Recommended model:** `openai/gpt-oss-120b` (GPT-OSS 120B).
- **Price:** GPT-OSS 120B US$0.15 in / US$0.60 out per 1M tokens, about US$0.000825 per answer.
  Also listed: GLM 5.3 Flash US$0.15 / US$0.50, MiniMax M3.1 Flash US$0.15 / US$0.60. Source:
  <https://www.together.ai/pricing>, checked 8 Dec 2026.
- **Data use:** not used for training without your opt-in. For zero retention, turn prompt storage
  off in **Settings > Privacy & Security**. Privacy: <https://www.together.ai/privacy>.
- **Environment variable:** `YUZU_TOGETHER_KEY`.

### Fireworks AI

- **Free or paid:** paid. Billed to your Fireworks account.
- **Get a key:** sign up at <https://fireworks.ai/> and create a key in your account.
- **Recommended model:** `accounts/fireworks/models/nemotron-lightning-3p5-30b-a3b` (Nemotron
  Lightning 3.5 30B).
- **Price:** Nemotron Lightning 3.5 30B US$0.05 in / US$0.20 out per 1M tokens, about US$0.000275
  per answer. Also listed: GLM 5.3 Flash US$0.15 / US$0.50. Source:
  <https://docs.fireworks.ai/serverless/pricing>, checked 8 Dec 2026.
- **Data use:** prompts are not used for training without your opt-in, and open-model prompts and
  answers are not stored by default. Privacy: <https://fireworks.ai/privacy-policy>.
- **Environment variable:** `YUZU_FIREWORKS_KEY`.

### Perplexity

- **Free or paid:** paid. Billed to your Perplexity API credits.
- **Get a key:** <https://console.perplexity.ai/>.
- **Recommended model:** `openai/gpt-6-luna` (GPT-6 Luna via Perplexity).
- **Price:** US$0.10 in / US$0.50 out per 1M tokens, about US$0.0006 per answer, with no
  per-request fees. Source: <https://docs.perplexity.ai/docs/agent-api/models>, checked 8 Dec 2026.
- **Data use:** not used to train models; retention depends on the model. Terms:
  <https://www.perplexity.ai/hub/legal/perplexity-api-terms-of-service>.
- **Environment variable:** `YUZU_PERPLEXITY_KEY`.

Notes:

- **Perplexity's models may draw on web search and cite outside sources.** That can mix content from
  other websites into answers about your business. Yuzu tells the AI to answer only from your pages
  and facts, but test Perplexity with real questions before you rely on it.
- Yuzu uses Perplexity's OpenAI-compatible Orchestrator API (Sonar chat completions ended on 27 Sep
  2026). It bills per token. Perplexity's web-search API is not used, because it charges per search,
  which Yuzu's budget can't count.

### Cohere

- **Free or paid:** paid. Billed to your Cohere account. Trial keys are rate limited and may not be
  used for production or commercial purposes: use a production key.
- **Get a key:** <https://dashboard.cohere.com/api-keys>.
- **Recommended model:** `command-r7b-12-2024` (Command R7B).
- **Price:** Command R7B US$0.0375 in / US$0.15 out per 1M tokens, about US$0.000207 per answer.
  Also listed: Command A US$2.50 / US$10.00. Source: <https://docs.cohere.com/docs/command-r7b>,
  checked 8 Dec 2026.
- **Data use:** logged prompts and answers are deleted after 30 days. Turn off training use under
  **Dashboard > Settings > Data Controls**. Policy: <https://cohere.com/data-usage-policy>.
- **Environment variable:** `YUZU_COHERE_KEY`.

### Alibaba Cloud Qwen

- **Free or paid:** paid. Billed to your Alibaba Cloud account. New users get a 90-day free token
  quota on some models; it is not a lasting free tier.
- **Get a key:** <https://modelstudio.console.alibabacloud.com/ap-southeast-1/>. Use a key from the
  **Singapore (international)** region; keys from other regions are refused. Keys start with `sk-`.
- **Recommended model:** `qwen3.7-flash` (Qwen 3.7 Flash).
- **Price:** Qwen 3.7 Flash US$0.03 in / US$0.13 out per 1M tokens (for requests up to 32K input
  tokens; Yuzu prompts are far below that), about US$0.00017 per answer. Also listed: Qwen Flash
  US$0.05 / US$0.40, Qwen Plus US$0.40 / US$4.00 (thinking-mode output price; without thinking the
  output is 1.20). Source: <https://www.alibabacloud.com/help/en/model-studio/model-pricing>,
  checked 8 Dec 2026.
- **Data use:** stored in Singapore and kept up to 30 days; not used for training without your
  consent. A workspace with Global deployment scope may process data in mainland China. Policy:
  <https://www.alibabacloud.com/help/en/model-studio/data-retention-policy>.
- **Environment variable:** `YUZU_QWEN_KEY`.

**Qwen keys can't be tested for free.** Qwen doesn't publish a model list, so **Test** has nothing
free to check. Yuzu says the key "can't be checked without a paid call" and doesn't make one. The
first real answer checks the key: watch the panel's **Overview** after you turn it on. **Choose
models** shows Yuzu's built-in list.

### Moonshot AI Kimi

- **Free or paid:** paid. Billed to your Moonshot AI account.
- **Get a key:** <https://platform.kimi.ai>. Keys start with `sk-`.
- **Recommended model:** `kimi-k3` (Kimi K3).
- **Price:** US$3.00 in / US$15.00 out per 1M tokens (uncached input price), about US$0.018 per
  answer. Not a low-cost option. Source: <https://www.kimi.ai/resources/kimi-k3-pricing>, checked
  8 Dec 2026.
- **Data use:** the default terms let Moonshot use content to improve its services; data may be
  stored outside your country. Terms: <https://platform.kimi.ai/docs/agreement/modeluse.md>.
- **Environment variable:** `YUZU_MOONSHOT_KEY`.

### Hugging Face Inference Providers

- **Free or paid:** paid. Billed to your Hugging Face account. The small monthly credits included
  with Hugging Face accounts are not a reliable free tier, so Yuzu treats every call as paid.
- **Get a key:** <https://huggingface.co/settings/tokens>. Tokens start with `hf_`.
- **Recommended model:** `openai/gpt-oss-20b` (GPT-OSS 20B).
- **Price:** GPT-OSS 20B US$0.17 in / US$0.36 out per 1M tokens, about US$0.000775 per answer. Also
  listed: Llama 3.1 8B Instruct US$0.22 / US$0.22. Source: <https://router.huggingface.co/v1/models>,
  checked 8 Dec 2026.
- **Data use:** requests are routed to third-party inference providers; each provider's own data
  policy applies. Terms: <https://huggingface.co/terms-of-service>.
- **Environment variable:** `YUZU_HUGGINGFACE_KEY`.

Hugging Face may send a request to any of several hosts, each with its own price. Yuzu counts the
**highest** of their prices, so the estimate errs high. When the model list loads, Yuzu uses the
live prices from it.

### Azure OpenAI

- **Free or paid:** paid. Billed to your Azure subscription.
- **Get a key:** in the Azure portal, <https://portal.azure.com/>. Create an Azure OpenAI resource
  and deploy a model in it.
- **Recommended model:** none: you use your own deployment.
- **Price:** you enter it (see below).
- **Data use:** runs in the Azure region you chose; not used to train models. Terms:
  <https://learn.microsoft.com/legal/cognitive-services/openai/data-privacy>.
- **Environment variables:** `YUZU_AZURE_ENDPOINT`, `YUZU_AZURE_KEY`.

Azure needs three things:

1. **Endpoint:** your resource's address, for example `https://my-resource.openai.azure.com`. It
   must be `https://` and end in `.openai.azure.com`, `.cognitiveservices.azure.com` or
   `.services.ai.azure.com`, with no path. Yuzu refuses any other address.
2. **Key:** one of the resource's keys.
3. **Deployment name:** the name you gave the deployment in Azure. After a passing **Test**, open
   **Choose models** and type it in the model field. Azure has no list for Yuzu to show.

Yuzu doesn't know your Azure price, so you enter the input and output price per 1M tokens next to
the deployment name. **Based on** fills them in from an OpenAI model's listed price; check them
against your Azure price sheet. A paid model with no price is never called.

### Custom endpoint

Any server with an OpenAI-compatible chat API: a model you run yourself (for example with Ollama or
vLLM), or a hosted service that Yuzu has no preset for.

- **Free or paid:** paid, unless you tick **Self-hosted, no cost**. Billed by the endpoint's
  operator, if anyone.
- **What you enter:** the **base URL** of the API (the part before `chat/completions`, ending in
  `/`) and, if the server needs one, a **key**. The key may stay empty.
- **Recommended model:** none: after a passing **Test**, open **Choose models**. Yuzu shows the
  server's model list if it has one; otherwise type the model name.
- **Price:** you enter it per model, unless the endpoint is self-hosted.
- **Data use:** you choose where the data goes. A self-hosted model keeps it on your own server.
- **Environment variables:** `YUZU_CUSTOM_BASE_URL`, `YUZU_CUSTOM_KEY`.

Rules for the address, to protect your server:

- It must use `https://`. No user name or password in it, and no `?` or `#` part.
- It must be a public address. A server on your own network (a private IP, or `localhost`) is
  refused unless the site config sets `ai.custom.allow_private` to `true` (or development mode is
  on). Plain `http://` is then allowed only for `localhost`, `127.x.x.x` and `[::1]`.
- Cloud metadata addresses (`169.254.x.x` and `fe80::`) are always blocked.
- Yuzu checks the address when you save it and again before every use, and never follows
  redirects.

**Self-hosted, no cost:** tick it when the model runs on your own hardware and nobody bills you per
call. The endpoint then counts as a **free** model: it is used in every AI mode (also **Free only**),
needs no price, and isn't counted against the budget. Leave it unticked for a hosted service that
bills you, and enter its price.

You can rename the endpoint in the panel (`ai.custom.label`, 1 to 40 characters). That name is
used in the AI order and in the privacy policy text.

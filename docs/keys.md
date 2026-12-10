# Free AI keys

Yuzu needs at least one AI key. The providers below have a free plan, and on it Yuzu only uses
their free models. Add more than one: when one is busy or over its daily limit, Yuzu asks the next.

Paste each key in the admin panel under **AI providers** and press **Test**. Keys are stored
encrypted on your server and never sent to the browser. Testing a key never costs anything.

Yuzu can also use paid providers (OpenAI, Anthropic Claude and others) with your own key and a
monthly budget. They are off until you choose a paid AI mode. See [AI providers](providers.md).

> The limits below are from Yuzu's provider list (`spec/providers.json`), **checked 7 Dec 2026**.
> Free tiers change often. The provider's own page (linked) is always the final word.

| Provider | Free limit (checked 7 Dec 2026) | What Yuzu uses |
|---|---|---|
| Groq | Per model: about 30 requests/min, 1,000 requests/day, 8,000 tokens/min (gpt-oss models) | GPT-OSS 20B, then GPT-OSS 120B |
| OpenRouter | `:free` models: 20 requests/min, 50 requests/day (1,000/day once 10 credits were ever bought) | Nemotron 3 Ultra, with two other free models as fallback |
| Cloudflare Workers AI | 10,000 neurons/day per account, resets 00:00 UTC (roughly 85 Yuzu answers) | GPT-OSS 120B |
| Google Gemini | Per model, per project (see Google's page). Only for visitors known to be outside the EEA, the UK and Switzerland | Gemini 3.5 Flash-Lite, if you add it |
| SambaNova Cloud | 20 requests/min, 20 requests/day and 200,000 tokens/day per model, while no payment method is linked. Preview models | GPT-OSS 120B, if you add it |

One visitor question is usually one AI request. Some features add a small extra request: a
question may be translated so it also finds pages in the other language, and the WhatsApp
hand-off writes a short summary.

The default order is: Groq GPT-OSS 20B → Groq GPT-OSS 120B → OpenRouter → Cloudflare. Gemini and
SambaNova are not in it: add them with **Choose models** after a passing **Test**. Yuzu also stops
using a free model for the day after 900 successful answers (setting `limits.per_provider_day`), a
little below Groq's daily limit.

## Groq (start here)

1. Open <https://console.groq.com/keys> and sign up or log in.
2. Click **Create API Key**, give it a name (for example "Yuzu, my site") and copy it. It starts
   with `gsk_`. Groq shows it only once.
3. In the Yuzu panel open **AI providers → Groq**, paste it and press **Test**.

Limits: <https://console.groq.com/docs/rate-limits>.
Data: Groq says API inputs and outputs are not retained by default (check their current terms).

Groq also has a paid plan on the same kind of key. If you upgrade your Groq account, set
**My account is on** to **Paid plan** on Groq's card in Yuzu (see
[providers.md](providers.md#free-plan-or-paid-plan-providers)).

## OpenRouter

1. Open <https://openrouter.ai/settings/keys> and sign up or log in.
2. Click **Create Key** and copy it. It starts with `sk-or-`.
3. In the Yuzu panel open **AI providers → OpenRouter**, paste it and press **Test**.

You don't need to buy credits. With no credits the free limit is 50 requests a day; buying 10
credits once raises it to 1,000 a day (in **Free only** mode Yuzu still only uses free models).

Limits: <https://openrouter.ai/docs/api-reference/limits>.
Data: OpenRouter passes requests to the model's provider, and some free providers may log
prompts. Check your OpenRouter account's privacy settings and the model pages.

Free models on OpenRouter are often busy upstream. That is why it is not first in the order.

## Cloudflare Workers AI

Cloudflare needs two things: your **account ID** and an **API token**.

1. Sign up or log in at <https://dash.cloudflare.com/>. A free account is enough; no domain is needed.
2. **Account ID:** it is the 32-character code (letters `a`–`f` and digits) in the dashboard
   address after you log in (`dash.cloudflare.com/<account ID>/…`), and it is also shown on the
   account's overview pages ("Account ID", with a copy button).
3. **API token:** open <https://dash.cloudflare.com/profile/api-tokens> → **Create Token**. Use
   the Workers AI template if it is offered, or a custom token with the permission **Account → Workers AI → Read**
   for your account. Create it and copy the token (shown only once).
4. In the Yuzu panel open **AI providers → Cloudflare Workers AI**, paste the account ID and the
   token, and press **Test**.

Limits and pricing: <https://developers.cloudflare.com/workers-ai/platform/pricing/>.
On the paid Workers plan, use above the free allowance is billed. If your account is on that plan,
set **My account is on** to **Paid plan** on Cloudflare's card in Yuzu, so the budget counts it.
Data: Cloudflare says it does not use Workers AI inputs to train models.

## Google Gemini

1. Open <https://aistudio.google.com/apikey>, sign in with a Google account and create a key.
2. In the Yuzu panel open **AI providers → Google Gemini**, paste it and press **Test**. For the
   free tier, the test only reads the model list.
3. Press **Choose models** and add **Gemini 3.5 Flash-Lite** to the AI order.

**The free tier is for visitors outside the EEA, the UK and Switzerland only.** Google's terms don't
allow it for apps used by people there. On the free plan Yuzu uses Gemini only for a visitor whose
country is known and outside those regions, and asks the next model for everyone else. Yuzu needs
a trusted country source for this; without one, Gemini's free tier is never used. Set one up under
[Visitor country](configuration.md#visitor-country-geo).

Data: free-tier prompts and answers may be reviewed by humans and used to improve Google's
products. If your Google project has billing on, every call is billed: set Gemini's plan to
**Paid plan** in Yuzu. Details: [providers.md](providers.md#google-gemini).

## SambaNova Cloud

1. Open <https://cloud.sambanova.ai/apis>, sign up and create a key.
2. In the Yuzu panel open **AI providers → SambaNova Cloud**, paste it and press **Test**.
3. Press **Choose models** and add **GPT-OSS 120B**.

SambaNova's free models are labelled **Preview**: for evaluation, and they may be removed at short
notice. With 20 requests a day, use it as a small backup, not your main provider. Linking a payment
method moves the account to the billed Developer tier: then set its plan to **Paid plan** in Yuzu.
Details: [providers.md](providers.md#sambanova-cloud).

## The free-only guard

Yuzu's default AI mode is **Free only**. In it, Yuzu calls only models that its provider list
(`spec/providers.json`) marks as free, on providers whose plan you left on **Free plan**. Anything
else is skipped, and the panel says why (for example "not known to be free (free plan)").

Paid models are called only when **all** of these hold:

- the AI mode is a paid one (**Free first**, **Paid first** or **Paid only**);
- the site's code doesn't set `allow_paid` to `false`;
- the monthly budget is above 0;
- you ticked the confirmation box for that budget;
- the call fits in what is left of this month's budget.

How the modes, the budget and the warnings work: [providers.md](providers.md#how-paid-ai-works).
To make sure a site never uses paid AI, set `allow_paid` to `false` in the host config (see
[configuration](configuration.md#allow_paid-changed-in-v02)).

### Why OpenRouter's free fallback list is restricted

OpenRouter hosts free and paid models behind the same key. A request can name several models
(`models`), and OpenRouter tries the next one when the first is busy. If any model in that list
were paid, a busy free model would quietly be replaced by a paid one and your account would be
billed.

So Yuzu only treats an OpenRouter request as free when **all** of these are true:

- the main model ends in `:free`;
- every fallback model in the list ends in `:free`;
- `provider.allow_fallbacks` is `false`, so OpenRouter can't route to anything outside the list;
- `provider.max_price` is set to `0` for both prompt and completion.

Any other OpenRouter model counts as paid. It is used only in a paid AI mode, with a price cap so
OpenRouter can't bill above Yuzu's estimate.

## Keys from the server instead of the panel

Developers can keep keys out of the database. Yuzu reads them in this order (first found wins):

1. Environment variables, named `YUZU_<PROVIDER>_<FIELD>`: `YUZU_GROQ_KEY`,
   `YUZU_OPENROUTER_KEY`, `YUZU_CLOUDFLARE_ACCOUNT` and `YUZU_CLOUDFLARE_KEY`, `YUZU_GEMINI_KEY`,
   `YUZU_SAMBANOVA_KEY`. The paid providers' names are in [configuration](configuration.md#ai-keys)
   and [providers.md](providers.md).
2. Keys passed in code: the `keys` option (plain PHP and the core), the `yuzu_ai_keys` filter
   (WordPress), or `config/yuzu.php` (Laravel).
3. Keys saved in the admin panel (encrypted).

The panel shows keys from 1 and 2 as read-only. See [configuration](configuration.md#ai-keys).

## When a key stops working

- **Test says the key is invalid:** create a new key and paste it again. Yuzu rests a provider
  for an hour (`limits.cooldown_broken`) after a bad key, so a successful **Test** is the quickest
  way to bring it back.
- **Rate limited:** the provider is rested for at least 60 seconds (or as long as the provider
  asks) and the next one answers.
- **A paid account is out of credit or has billing off:** the provider is rested for an hour, like
  a bad key. Top up the account, then press **Test**.
- **All providers busy:** visitors see a short "try again" message (`503 unavailable`). Add
  another provider or see [troubleshooting](troubleshooting.md#503-unavailable).

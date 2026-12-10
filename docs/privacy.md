# Privacy and data

What Yuzu stores, where, for how long, and what it sends to AI providers. This page describes
how the software works. It is not legal advice: you, the site owner, decide how you use Yuzu and
are responsible under the law that applies to you.

## Where data lives

Everything Yuzu stores is in **your own database**:

| Platform | Where |
|---|---|
| WordPress | your WordPress database, tables `wp_yuzu_*` (your table prefix + `yuzu_`) |
| Laravel | your app's database connection, tables `yuzu_*` (or a SQLite file you choose) |
| Plain-PHP folder | a SQLite file in the data folder the installer created (outside the web root where the host allows it), or your MySQL database |

Yuzu has no server of its own and sends nothing to its authors. The only outside services it
talks to are the AI providers you add keys for, your own site (when crawling), and your lead
email and webhook, if you set them.

## What is stored

| Data | Stored as | Kept for |
|---|---|---|
| Chat messages (visitor questions and assistant answers), the page path they were asked on, language, which AI model answered, 👍/👎 feedback | plain text in the database | `retention.chat_days` (default **30 days**) after the conversation's last message |
| Conversation details: a random token, a short reference (`YZ-XXXX`) when WhatsApp hand-off was used, consent time | plain | with the conversation |
| Visitor IP address | **never stored as is**: only a keyed hash (HMAC-SHA256), used for rate limits | with the message, conversation or lead it belongs to |
| Lead form: name, phone, email, message and extra fields (e.g. budget, area) | **encrypted** (AES-256-GCM); phone and email also as keyed hashes so the admin can search by exact value | `retention.lead_days` (default **365 days**) after the lead was created |
| Lead status, the admin's note, consent time and consent text version | plain | with the lead |
| AI usage log: provider, model, purpose, status, tokens, time taken, estimated cost, free or paid, and the conversation's number | plain, no visitor text | `retention.usage_days` (default 180 days) |
| Monthly AI cost totals per model, and the month's budget state | plain, no visitor data | 24 months |
| Rate-limit counters and provider cool-downs | plain | minutes to a day |
| AI keys | **encrypted** (AES-256-GCM) | until you remove them |
| Admin password (plain-PHP folder, Laravel password mode) | password hash | until changed |
| Your facts and the text of your public pages (crawl) | plain | until you change or re-crawl them |
| On WooCommerce: store facts (address, currency and VAT display, delivery zones, payment method names, policy page links) | plain, read from shop settings only, never orders or customers | until the next rebuild |
| Visitor country | **never stored** (see [Visitor country](#visitor-country)) | not kept |

**On the visitor's device:** the widget keeps the conversation token and the last 30 messages in
the browser's `localStorage` (key `yuzu.v1:<your host>`), so the chat survives a page change.
The chat API sets no cookies. "New chat" clears the browser copy (the server copy stays until
the retention period ends); "Delete my chat" clears both. The admin panel sets a
login cookie for admins only, in password mode.

### Deletion needs the daily job

Old chats, leads and usage rows are deleted by a clean-up job, not on the fly:

- WordPress: WP-Cron (daily). WP-Cron runs when the site gets visits, or from a real cron if you set
  one up.
- Laravel: `yuzu:cleanup`, scheduled daily (needs the usual `schedule:run` cron entry).
- Plain-PHP folder: `cron.php` (set it up hourly, see [install/php.md](install/php.md#5-cron-recommended)).

If the job never runs, nothing is deleted. Check it in [troubleshooting](troubleshooting.md#cron-on-shared-hosting).

## Hashing and encryption

- Each install has a **secret** (64 hex characters). Separate keys for encryption, IP hashing,
  blind indexes and sessions are derived from it (HKDF-SHA256).
- **Encryption:** AES-256-GCM, a new random IV each time, and each field bound to its name, so an
  encrypted phone number can't be pasted into another field. Without the secret, a copy of the
  database alone does not reveal API keys or lead details.
- **IP hashes:** HMAC-SHA256 keyed with the secret. IPv6 addresses are grouped by their /64
  network. A hash can't be turned back into an IP without the secret, but anyone who has the
  secret can check whether a given IP made a request. Treat hashes as pseudonymous data, not
  anonymous data.
- Chat messages are **not** encrypted (the admin needs to read and search them). They are
  deleted after the retention period.

Keep the secret outside the web root and out of database backups where you can (WordPress:
`YUZU_SECRET` in `wp-config.php`; Laravel: `.env`; plain PHP: `config.php` outside the web root).

## What is sent to AI providers

For each answer, Yuzu's server (not the visitor's browser) sends the provider that answers:

- the instructions (system prompt): your business name, site address, the **page address the
  visitor is on** (path only, no query string), working hours, the pack's rules;
- the facts and page excerpts that match the question;
- the visitor's question and up to 6 earlier messages of the same conversation
  (`limits.history_messages`).

Some features send a little more:

- **Search in the other language:** the visitor's question may be sent to be translated.
- **WhatsApp hand-off:** up to the last 10 visitor messages, to write a 1–2 sentence summary.

**Never sent:** visitor IP addresses or their hashes, the visitor's country, cookies, browser
details, and lead form data (name, phone, email). The request comes from your server, so the provider sees your
server's IP address, not the visitor's.

**But:** anything a visitor types into the chat is sent as written. If they type their phone
number in a message, the provider receives it. The built-in notice asks visitors not to share
sensitive personal data.

### Which providers receive messages

Only the providers in your **AI order** that can be used in the current **AI mode**, with a key set:

- In **Free only** (the default), only free models: Groq, OpenRouter, Cloudflare Workers AI, and
  Gemini or SambaNova if you added them.
- In a **paid mode** (*Free first*, *Paid first*, *Paid only*), the paid providers in your AI order
  receive visitor messages too, in exactly the same way: the same instructions, facts, question and
  history. Saving a paid key without a paid mode sends them nothing.
- **Gemini's free tier** only receives messages from visitors whose country is known and outside
  the EEA, the UK and Switzerland.

Each provider has its own terms. Yuzu's notes on each one, with links to their terms, are in
[AI providers](providers.md). For example:

| Provider | Data note (from `spec/providers.json`) |
|---|---|
| Groq | API inputs and outputs are not retained by default. |
| OpenRouter | Requests go on to the model's provider; some free providers may log prompts. |
| Cloudflare Workers AI | Inputs are not used to train models. |
| Google Gemini | Free-tier prompts and answers may be reviewed by humans and used to improve Google's products. Paid-tier data is not used that way. |
| OpenAI | Not used for training by default; may be kept up to 30 days for abuse monitoring. |
| DeepSeek | Processed and stored in **China**. |
| Alibaba Cloud Qwen | Stored in Singapore, kept up to 30 days. A workspace with Global deployment scope may process data in mainland China. |
| Moonshot AI Kimi | The default terms let Moonshot use content to improve its services. |
| Azure OpenAI | Runs in the Azure region you chose; not used to train models. |
| Custom endpoint | You choose where the data goes. A self-hosted model keeps it on your own server. |

Read each provider's current terms before you use it, and name the providers you use in your
privacy policy. Provider servers may be outside the UAE.

### The ready policy text

The panel's **Privacy** page (and WordPress's **Settings → Privacy → Policy guide**) has a ready
paragraph that names the AI services. It lists every provider that can be used in the current AI
mode and has a key set. Paid providers appear only in a paid mode. Gemini's free tier is listed as
"Google Gemini (only for visitors outside the EEA, the UK and Switzerland)". It always adds:
"Some of these services process data outside the UAE (for example in the United States or China)."
That is true of every provider Yuzu can use, free ones included. The Privacy screen also shows which providers receive
visitor messages in the current mode. Check the text again after you change the AI mode or order.

### Visitor country

Gemini's free tier may only be used for visitors outside the EEA, the UK and Switzerland. To follow
that rule, Yuzu can read the visitor's country from a source you trust: your platform (a WordPress
filter, a Laravel or plain-PHP setting) or Cloudflare's `CF-IPCountry` header. See
[configuration](configuration.md#visitor-country-geo).

The country is used for that one routing decision and then dropped. It is **never stored** (not in
chats, usage rows, logs or leads) and **never sent** to an AI provider. Yuzu ships no GeoIP
database and calls no outside service to find it. Without a country source, nothing is read and
Gemini's free tier is simply not used.

## Consent

- **Chat notice:** the widget shows a short notice at the top of the chat (your text, or the
  built-in one: chats are kept for N days; don't share sensitive personal data).
- **Consent gate (optional):** with `privacy.require_consent` on, visitors must press
  "Agree and start" before they can chat. Yuzu stores the time of consent with the conversation.
- **Lead form:** always has a required consent checkbox ("I agree that … may contact me about my
  request and store these details as described in the privacy policy"). Yuzu stores the time and
  the consent text version (`v1`). Leads without consent are refused.
- Link your privacy policy with `privacy.policy_url`.

## Visitor rights: access, export, deletion

- **Visitor:** "Delete my chat" in the chat menu deletes that conversation, its messages and any
  leads sent from it, on the server and in the browser.
- **Admin, Privacy page:** find one person's data by phone, email or chat reference (`YZ-XXXX`).
  It finds their leads, the chats linked to those leads, and chats whose messages mention that
  phone or email. From there: **export** (a JSON file) or **erase** (asks for confirmation).
- **Admin, Leads page:** CSV export, edit status and notes, delete one lead.
- **WordPress:** Tools → Export Personal Data / Erase Personal Data include Yuzu's leads and
  chats for an email address.
- **Policy text:** the panel (and WordPress's Settings → Privacy → Policy guide) offers a ready
  paragraph in English and Arabic listing what is stored, the AI providers in use, the retention
  days and how to ask for deletion. Review it before you publish it.

## UAE PDPL notes

The UAE Personal Data Protection Law (Federal Decree-Law No. 45 of 2021) applies to many
businesses that process personal data in the UAE. Free zones such as DIFC and ADGM have their own
data protection laws. Yuzu does not make you compliant on its own. It gives you tools that help:

- **Purpose and minimisation:** only name and phone are required on the lead form; email and
  message can be optional, required or off.
- **Consent:** recorded with a time stamp for leads, and optionally before chatting.
- **Retention limits:** chats and leads are deleted after the periods you set.
- **Access and erasure requests:** the Privacy page and WordPress's tools find, export and delete
  one person's data.
- **Security:** lead details and keys are encrypted, IPs are hashed, the admin panel needs a login.
- **Cross-border transfers:** chat messages go to AI providers whose servers may be outside the
  UAE. Check whether this needs a legal basis or a notice in your case, and say it in your policy.
  This matters most for paid providers you pick yourself: **DeepSeek** processes and stores data
  in China, and some others may store data outside your country (see each provider's note in
  [AI providers](providers.md)). An Azure OpenAI resource in a region you choose, or a self-hosted
  model on your own server, keeps more control over where data goes.

Questions about what the law requires of your business are for a qualified adviser.

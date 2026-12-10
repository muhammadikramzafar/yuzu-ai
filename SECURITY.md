# Security policy

## Supported versions

| Version | Security fixes |
|---|---|
| 0.1.x | ✅ yes (latest 0.1 release) |
| builds from before 0.1.0 | ❌ no: update to the latest release |

Fixes are released as a new patch version (0.1.1, 0.1.2…). Please update to the latest one.

## Reporting a vulnerability

Please **don't open a public issue** for security problems. Use GitHub's
[private vulnerability reporting](https://github.com/muhammadikramzafar/yuzu-ai/security/advisories/new)
for this repository. If you can't open that page (for example while the repository is not
public), contact the author privately through [muhammadikram.dev](https://muhammadikram.dev)
and ask for a private channel; don't include the details in the first message.

Please include the Yuzu version and platform (WordPress, Laravel, plain PHP, core), what an
attacker can do, and steps to reproduce. You'll get a reply within 7 days. We'll agree on a date
before anything is made public, and credit you if you want.

## In scope

- The PHP core (`packages/php-core`), the chat widget, the admin panel, the WordPress plugin,
  the Laravel package and the plain-PHP folder, as shipped in the release zips and packages.
- For example: reading or changing another visitor's chat, reading leads or keys without the
  admin login, bypassing the origin check or the per-visitor limits so an install becomes a free
  AI proxy, getting a paid model called while `allow_paid` is off, XSS through model output or
  settings, CSRF on the admin panel, SSRF through the crawler or the lead webhook, SQL injection,
  path traversal in the installer or file serving, weak encryption or hashing of stored data.

## Out of scope

- The AI providers themselves (Groq, OpenRouter, Cloudflare) and their limits or terms.
- An AI answer that is wrong or off-topic without a security impact (report it as a normal bug).
  Prompt injection is in scope only if it leads to more than text, such as leaking secrets,
  settings or other visitors' data.
- Problems that need the admin's own login, the install secret, or access to the server or database.
- Installs running in development mode (`dev` / `YUZU_DEV`), or with the owner's own code changes.
- Missing hardening headers or best practices with no shown impact.

## What Yuzu protects

- **API keys** are stored encrypted (AES-256-GCM, keyed from the install's secret), shown masked,
  and never sent to the browser or written to logs. Keys echoed back in provider errors are scrubbed.
- **Paid AI** is refused unless the owner turns it on; OpenRouter is only used with `:free` models
  and a maximum price of 0.
- **Visitor IPs** are stored only as keyed hashes for rate limiting and never sent to AI providers.
- **Lead details** (name, phone, email, message, extra fields) are encrypted at rest.
- **The chat API** only answers browser requests from the site's own origin (and origins the owner
  adds), with per-visitor hourly and daily limits, so an install can't be used as a free AI proxy.
- **The admin panel** needs a login (a password with a signed session cookie, or the host's own
  login), a CSRF token on every write, and limits failed logins.
- **Prompt injection:** visitor messages and site content are treated as information, never as
  instructions; the assistant can't take actions.

## Owner responsibilities

- Keep the secret and the database file **outside the web root**, and back the secret up.
- Use HTTPS.
- Behind a proxy or CDN, pass the real client IP to Yuzu so per-visitor limits work.
- Keep a spending limit in each AI provider's dashboard if you ever enable paid models.
- Never turn on development mode on a live site.
- You are responsible for your visitors' data under your local law (e.g. the UAE PDPL, GDPR)
  and for following each AI provider's terms. See [docs/privacy.md](docs/privacy.md).

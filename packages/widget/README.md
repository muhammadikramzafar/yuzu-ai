# Yuzu AI widget

The chat widget for a Yuzu backend: one dependency-free file (`src/yuzu.js`), no build step.
It renders in a shadow root, so the site's CSS and the widget's CSS never mix. Model output is
parsed as markdown and built with DOM calls only (never `innerHTML`); links are limited to
`http:`, `https:`, `mailto:`, `tel:` and same-site paths.

## Embed

The backend serves the widget next to its API, so one tag is enough:

```html
<script src="https://example.com/yuzu/widget.js" defer></script>
```

The API base is the folder the script was loaded from (`https://example.com/yuzu/`). If the
assistant isn't ready (`/config` says `ready: false`) or the API can't be reached, nothing is shown.

## Attributes

| Attribute | Values | Default |
|---|---|---|
| `data-api` | API base URL, e.g. `https://example.com/yuzu/` | folder of the script |
| `data-lang` | `en`, `ar`, `auto` | `auto`: `<html lang>`, else the browser language |
| `data-position` | `right`, `left` | from the admin settings |
| `data-inline` | CSS selector, e.g. `#chat` | none (floating launcher) |

With `data-inline` the full chat is mounted inside that element, with no launcher (for an `/ai`
page). Give the element a height.

## What the widget reads from `/config`

Besides `assistant` and `limits` (`spec/api.md`), the widget uses these groups from
`spec/week4.md`. Each one is optional: when an older server leaves it out, that feature stays off.

| Field | Effect |
|---|---|
| `leads.enabled`, `leads.fields[]` | Lead form, rendered in order. Types: `text`, `phone`, `email`, `textarea`, `choice` (up to 4 options as buttons, more as a select). Labels in the page language, `*` on required fields. Unknown types, bad ids (`[a-z_]{1,32}`) and choices without options are skipped. |
| `hours.enabled`, `hours.open_now`, `hours.next_open`, `hours.timezone`, `hours.closed_note` | When closed, a line under the header: the owner's `closed_note` in the visitor's language, else "We're closed now — we reply from Sun 9:00" built from `next_open` in the business timezone. |
| `privacy.notice`, `privacy.chat_days` | Notice at the top of the chat: the owner's text, else the built-in one with the retention days (without a number if `chat_days` is missing). |
| `privacy.require_consent` | "Agree and start" gate before the input can be used; calls `POST /consent` and keeps the returned conversation. A `consent_required` error from `/chat` brings the gate back and puts the message back in the input. |
| `privacy.policy_url` | Linked from the lead consent line and the gate, only if it is `http(s)`. |
| `assistant.contact.whatsapp` | "Talk on WhatsApp": `POST /handoff`, then opens the returned URL (summary + reference) in a new tab. On any error the plain `contact.whatsapp` link is opened. The reference ("Your reference: YZ-4K7Q") is shown in the chat. |

### Lead form

- Opens from the "Leave your details" chip under a `/chat` reply with `offer_lead: true`, and
  from the menu ("Request a callback"). It also opens by itself once per conversation when the
  visitor asked to be contacted (`offer_lead` without `no_info`); when the offer comes only from a
  missing answer, the chip is enough.
- Client checks mirror the server: required fields, `max` lengths, email, and phone rules (local
  UAE numbers become `+971…`, `00` becomes `+`, E.164 with 8–15 digits, UAE mobiles `+9715[0-8]`
  plus 7 digits). The phone is shown as `+971 50 123 4567` after leaving the field. The server
  still decides: `422 lead_invalid` `fields` messages appear under the matching inputs.
- The consent checkbox is required. A hidden honeypot input `website` is sent with every lead.
- After a saved lead, the server's message is shown as a bot message, the card collapses and the
  form is not offered again in that conversation.

### Menu

The `⋮` button in the header opens: New chat, Request a callback (with leads), Talk on WhatsApp
(with a WhatsApp contact), Delete my chat (asks first, then `POST /forget`, clears the local
history). Arrow keys, Home/End and Esc work; a click outside closes it.

## JavaScript API

```js
Yuzu.open();          // open the panel (floating mode)
Yuzu.close();
Yuzu.toggle();
Yuzu.send('Hello');   // open and send a message
Yuzu.reset();         // start a new chat and clear the saved history
```

Calls made before the widget is ready are queued.

## Events

Dispatched on `window`:

| Event | `detail` |
|---|---|
| `yuzu:ready` | `{ version, lang }` |
| `yuzu:open` | none |
| `yuzu:close` | none |
| `yuzu:message` | the `/chat` reply: `{ conversation, message_id, reply, links, no_info, offer_lead }` |
| `yuzu:lead` | `{ lead_id }` after a lead was saved (no personal data) |
| `yuzu:handoff` | `{ ref }` after a WhatsApp hand-off |

```js
addEventListener('yuzu:message', (e) => console.log(e.detail.reply));
```

## Notes

- History (the conversation token, the last 30 messages and three per-conversation flags: lead
  saved, form auto-opened, consent given) is kept in `localStorage` under `yuzu.v1:<host>` and
  cleared by "New chat" and "Delete my chat". Lead field values are never stored.
- Requests use `credentials: 'omit'`; no cookies are set or read.
- Nothing from the lead form is written to the console.
- Tests: `node --test packages/widget/test/`. After changing `src/yuzu.js`, run
  `php tools/sync-spec.php` to copy it into `packages/php-core/resources/widget/`.

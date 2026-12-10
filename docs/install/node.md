# Install on Node.js (node:http, Express, Fastify, Next.js)

Yuzu's Node core is `@yuzu-ai/core` (Node 22.13 or newer). It answers the same HTTP API as the PHP
core: the widget, the admin panel and the database are interchangeable.

> Nothing is published to npm yet (the package is `private` until 1.0). Use it from the monorepo
> workspace until then.

## 1. Create the app

```js
// yuzu.js
import { createYuzu } from '@yuzu-ai/core';
import { nodeRuntime, sqlite } from '@yuzu-ai/core/node';

export const yuzu = createYuzu({
  secret: process.env.YUZU_SECRET,                 // 64 hex characters: npx yuzu secret
  database: await sqlite('/var/lib/yuzu/yuzu.sqlite'),
  runtime: nodeRuntime(),
  config: { site: { name: 'Acme', url: 'https://acme.ae' } },
});
```

Other databases: `mysql('mysql://user:pass@host:3306/db')` (install `mysql2`) or
`postgres(process.env.DATABASE_URL)` (install `pg`), both from `@yuzu-ai/core/node`.

Email (lead and budget notices): `mailer: smtpMailer(process.env.YUZU_SMTP_URL)`, `mailFrom:
'yuzu@acme.ae'` (install `nodemailer`). Without a mailer, emails count as failed and the panel says so.

Every adapter runs `yuzu.install()` (create or upgrade the tables) once before the first request.
Run `npx yuzu install` at deploy time if you prefer to do it explicitly.

Scheduled work (clean-up, crawl refresh): call `await yuzu.scheduled()` every 10 minutes from your
own scheduler, or use `npx yuzu serve`, which runs it for you.

## 2. Mount it

The public API lives under `/yuzu/` and the admin panel under `/yuzu-admin/` (options `publicPath`
and `adminPath`). Requests outside those paths stay your application's.

### node:http

```js
import http from 'node:http';
import { createRequestListener } from '@yuzu-ai/core/http';
import { yuzu } from './yuzu.js';

http.createServer(createRequestListener(yuzu, {
  fallthrough: (req, res) => { res.writeHead(404); res.end(); },   // your other routes
})).listen(8080);
```

Or the one-liner the CLI and Docker image use: `await serve(yuzu, { port: 8080, host: '0.0.0.0' })`.

### Express (4 or 5)

```js
import express from 'express';
import { yuzuExpress } from '@yuzu-ai/core/express';

const app = express();
app.use(yuzuExpress(yuzu));     // BEFORE express.json(): Yuzu reads the raw body
app.use(express.json());
app.listen(3000);
```

### Fastify (4 or 5)

```js
import Fastify from 'fastify';
import { yuzuFastify } from '@yuzu-ai/core/fastify';

const app = Fastify();
await app.register(yuzuFastify, { yuzu });
await app.listen({ port: 3000 });
```

The plugin keeps its own content-type parser inside its own context; your other routes are not affected.

### Next.js App Router

```js
// app/yuzu/[...path]/route.js
import { yuzuRoute } from '@yuzu-ai/core/next';
import { yuzu } from '@/lib/yuzu';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const { GET, HEAD, POST, OPTIONS } = yuzuRoute(yuzu, { ip: (req) => req.headers.get('x-real-ip') });

// app/yuzu-admin/[[...path]]/route.js
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const { GET, HEAD, POST, PUT, DELETE } = yuzuRoute(yuzu, { ip: (req) => req.headers.get('x-real-ip') });

// app/api/yuzu-cron/route.js  (vercel.json: { "crons": [{ "path": "/api/yuzu-cron", "schedule": "*/10 * * * *" }] })
import { yuzuCron } from '@yuzu-ai/core/next';
export const runtime = 'nodejs';
export const { GET } = yuzuCron(yuzu, { secret: process.env.CRON_SECRET, budgetSeconds: 50 });
```

The route folder must match `publicPath`/`adminPath`. The Edge runtime is not supported. `CRON_SECRET`
must be at least 16 characters; without it the cron route always answers 401.

## 3. The visitor's address (rate limits)

Yuzu limits chats and leads per visitor address. By default it uses the address of the TCP
connection, which is right when nothing sits in front of Node. Behind a reverse proxy or a CDN every
visitor would then share the proxy's address, so tell Yuzu about the proxy, and **only** about the
proxy:

| Host | Setting |
|---|---|
| node:http / `serve()` / `npx yuzu serve` | `trustProxy: ['127.0.0.1', '10.0.0.0/8']` (your proxies' addresses or ranges), or `trustProxy: true` when the server is reachable through the proxy alone (bound to 127.0.0.1 or a private network). CLI: `YUZU_TRUST_PROXY=1`. Or `ipHeader: 'cf-connecting-ip'` for a header your proxy sets and overwrites (CLI: `YUZU_IP_HEADER`). |
| Express | `app.set('trust proxy', 'loopback')` or your proxies' ranges; Yuzu uses `req.ip`. |
| Fastify | `Fastify({ trustProxy: '127.0.0.1' })` or your proxies' ranges; Yuzu uses `request.ip`. |
| Next.js | the `ip` option: read the header your platform sets (`x-real-ip` on Vercel, the default there). |

Never trust everyone (`'*'`, `0.0.0.0/0`, Express `true` on a server the internet can reach directly):
any visitor could then send `X-Forwarded-For` with a made-up address and dodge the limits. With a
list, Yuzu walks `X-Forwarded-For` from the right, skips your proxies and takes the first address that
isn't one; the left-most entry, which the client controls, is never used blindly.

## 4. Limits the adapters enforce

- Request bodies: the first 64 KiB are kept (as the PHP core reads them); the rest is dropped as it
  arrives. Up to 1 MiB more is read so the connection can be reused; beyond that the connection is
  closed after the answer.
- Responses are written as Yuzu builds them: every `Set-Cookie` stays a separate header with its flags.
- An unexpected error answers `500 server_error` without details; the log line names the error class only.

## 5. Outgoing requests

`nodeRuntime()` sends provider, webhook and crawler requests itself: no redirects are followed, TLS
certificates are always verified, no `HTTP(S)_PROXY` is used, and requests that must reach a public
address (webhooks, the crawler, a custom AI endpoint) are pinned to the checked address, which is
checked again once connected, before anything is sent. A private CA can be added with
`nodeRuntime({ transportOptions: { ca } })`; the system's roots stay trusted.

# Install with Docker

Image: `docker/Dockerfile` (Node 24 alpine, runs as the `node` user, uid 1000). It runs
`node packages/node-core/bin/yuzu.js serve` on port 8080 and the scheduled run every 10 minutes.
SQLite lives on the `/data` volume together with the generated secret (if you set none).

> Nothing is published: build the image yourself from the repository root.

```bash
docker build -f docker/Dockerfile -t yuzu-ai .
docker run -d --name yuzu -p 127.0.0.1:8080:8080 -v yuzu-data:/data \
  -e YUZU_SECRET=$(openssl rand -hex 32) -e YUZU_SITE_URL=https://your-site.example yuzu-ai
docker exec yuzu node packages/node-core/bin/yuzu.js setup-code
```

Or `docker/docker-compose.yml`: it keeps the secret in a Docker secret file, binds the port to
`127.0.0.1` for a reverse proxy (`YUZU_TRUST_PROXY=1` is only safe then), and has commented-out
MariaDB and Postgres services. Keep a copy of the secret: stored keys and the admin password depend on it.

Environment: `YUZU_SECRET` or `YUZU_SECRET_FILE`, `YUZU_DATABASE` (`sqlite:/data/yuzu.sqlite`,
`mysql://...`, `postgres://...`), `YUZU_SITE_URL`, `YUZU_SITE_NAME`, `YUZU_TRUST_PROXY`,
`YUZU_IP_HEADER`, `YUZU_SMTP_URL`, `YUZU_MAIL_FROM`, `YUZU_<PROVIDER>_<FIELD>` keys.
The health check is `GET /yuzu/health`.

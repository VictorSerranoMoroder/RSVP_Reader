# RSVP Reader

A self-hosted web app for reading PDF and EPUB books with **Rapid Serial Visual Presentation**: one word at a
time, at a fixed point on the screen, with the anchor letter of every word in the same place so your eyes
never move.

- Private library per user, with reading progress synced between devices.
- Works on phones, tablets and desktops; installable as a PWA.
- Speed dial, tap zones (previous phrase / play-pause / next phrase), press-and-hold to pause, keyboard shortcuts.
- Day, Night, OLED Black, Sepia, Paper / E-ink, Dusk and High Contrast themes; serif, sans-serif and
  dyslexia-friendly fonts.
- Admin area: user accounts, quotas, any user's library, audit log.
- One container, SQLite by default (PostgreSQL optional). Runs on `linux/amd64` and `linux/arm64`.

---

## Contents

1. [Installation](#installation)
2. [First sign-in](#first-sign-in)
3. [Configuration](#configuration)
4. [HTTPS with a reverse proxy](#https-with-a-reverse-proxy)
5. [Upgrading](#upgrading)
6. [Backup and restore](#backup-and-restore)
7. [Using PostgreSQL](#using-postgresql)
8. [Using the reader](#using-the-reader)
9. [Development](#development)

---

## Installation

You need Docker with the Compose plugin.

```bash
git clone <this repository> rsvp-reader
cd rsvp-reader
cp .env.example .env
```

Edit `.env` and set at least:

```ini
SESSION_SECRET=<a long random string, e.g. the output of: openssl rand -base64 48>
ADMIN_USERNAME=admin
ADMIN_PASSWORD=<a temporary password, at least 10 characters>
```

Then start it:

```bash
docker compose up -d
```

The app listens on port `8080` (change `HOST_PORT` in `.env` to publish another port). Check it is healthy:

```bash
docker compose ps          # STATUS shows "(healthy)"
curl http://localhost:8080/healthz
```

To use a prebuilt image instead of building locally, set `RSVP_IMAGE` in `.env`
(for example `RSVP_IMAGE=ghcr.io/<owner>/rsvp-reader:latest`) and run `docker compose pull && docker compose up -d`.

### Multi-architecture images

The image builds for both `linux/amd64` and `linux/arm64` (Raspberry Pi 4/5, ARM VPS):

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t <registry>/rsvp-reader:latest --push .
```

The included GitHub Actions workflow (`.github/workflows/docker.yml`) runs the tests and publishes multi-arch
images to GitHub Container Registry.

---

## First sign-in

1. Open `http://<server>:8080` and sign in with `ADMIN_USERNAME` / `ADMIN_PASSWORD`.
2. You are asked to choose a new password straight away.
3. Go to **Admin → New user** to create accounts. There is no public sign-up: only admins create accounts.
   New users choose their own password at first sign-in (this can be turned off per user).

`ADMIN_PASSWORD` is only used when no admin exists yet. You can remove it from `.env` after the first start.

---

## Configuration

All settings are environment variables (see `.env.example`, which documents each one). Any variable can also be
read from a file by adding `_FILE`, which works with Docker secrets:

```yaml
services:
  app:
    environment:
      SESSION_SECRET_FILE: /run/secrets/session_secret
    secrets: [session_secret]
secrets:
  session_secret:
    file: ./session_secret.txt
```

| Variable                 | Default                 | Description                                                         |
|--------------------------|-------------------------|---------------------------------------------------------------------|
| `PORT`                   | `8080`                  | HTTP port inside the container                                      |
| `DATABASE_URL`           | `sqlite:///data/app.db` | Database connection (`sqlite://…` or `postgres://…`)                |
| `DATA_DIR`               | `/data`                 | Storage root (database, books, covers, extracted text)              |
| `SESSION_SECRET`         | *(required)*            | Secret for signing sessions (≥ 16 characters)                       |
| `ADMIN_USERNAME`         | `admin`                 | First admin, created on first start only if no admin exists         |
| `ADMIN_PASSWORD`         | *(required first start)*| First admin password; must be changed at first sign-in              |
| `MAX_UPLOAD_MB`          | `200`                   | Maximum upload size per file                                        |
| `SESSION_TTL_DAYS`       | `30`                    | Idle session lifetime with "Remember me"                            |
| `SESSION_IDLE_HOURS`     | `24`                    | Idle session lifetime without "Remember me"                         |
| `TRUSTED_PROXIES`        | *(empty)*               | Comma-separated IPs/CIDRs whose `X-Forwarded-*` headers are trusted |
| `LOG_LEVEL`              | `info`                  | `fatal`, `error`, `warn`, `info`, `debug` or `trace`                |
| `MIN_PASSWORD_LENGTH`    | `10`                    | Minimum password length                                             |
| `LOGIN_MAX_FAILURES`     | `5`                     | Failed sign-ins before a lockout (lockout doubles each time)         |
| `COOKIE_SECURE`          | `auto`                  | `Secure` cookie flag: `auto`, `true` or `false`                     |
| `PROCESSING_CONCURRENCY` | `1`                     | Books processed in parallel                                         |

Logs are JSON lines on stdout (`docker compose logs -f app`). Passwords and session tokens are never logged.

---

## HTTPS with a reverse proxy

Run the app behind a reverse proxy that terminates TLS. Tell the app which proxy to trust, so that client IP
addresses (used for sign-in rate limiting) and the HTTPS scheme are taken from `X-Forwarded-*` headers only
when they come from your proxy:

```ini
# .env – the Docker networks the proxy connects from
TRUSTED_PROXIES=172.16.0.0/12
```

The session cookie is marked `Secure` automatically when the browser connects over HTTPS.

### Caddy

`docs/Caddyfile` contains a complete example. The short version:

```caddyfile
reader.example.com {
    encode zstd gzip
    request_body {
        max_size 210MB
    }
    reverse_proxy app:8080
}
```

Add Caddy to `docker-compose.yml` (or use `docs/docker-compose.caddy.yml`):

```bash
docker compose -f docker-compose.yml -f docs/docker-compose.caddy.yml up -d
```

### Traefik

`docs/docker-compose.traefik.yml` shows the labels for Traefik v3 with Let's Encrypt:

```bash
docker compose -f docker-compose.yml -f docs/docker-compose.traefik.yml up -d
```

When you publish the app only through the proxy, remove the `ports:` section from the `app` service.

---

## Upgrading

```bash
git pull                       # or change RSVP_IMAGE to the new tag
docker compose build           # or: docker compose pull
docker compose up -d
```

Database schema changes are applied automatically and safely at start-up (each migration runs in a
transaction). All data lives in the `rsvp-data` volume, so it survives restarts and upgrades. Take a backup
before upgrading.

---

## Backup and restore

Everything that must survive is in the named volume `rsvp-data` (mounted at `/data`):

```
/data/app.db                 SQLite database (users, progress, settings, audit log)
/data/books/{bookId}/        original file, cover and extracted text of each book
```

### Back up

Stop the app briefly so the SQLite database is consistent, archive the volume, then start again:

```bash
docker compose stop app
docker run --rm -v rsvp-reader_rsvp-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/rsvp-backup-$(date +%F).tar.gz -C /data .
docker compose start app
```

(The volume name is `<project>_rsvp-data`; check it with `docker volume ls`.)

For a backup without downtime, copy the database with SQLite's online backup and archive the books folder:

```bash
docker compose exec app node -e "new (require('node:sqlite').DatabaseSync)('/data/app.db').exec(\"VACUUM INTO '/data/app-backup.db'\")"
docker run --rm -v rsvp-reader_rsvp-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/rsvp-backup-$(date +%F).tar.gz -C /data app-backup.db books
```

If you use PostgreSQL, back up the database with `pg_dump` and the volume `rsvp-data` (books) as above:

```bash
docker compose exec postgres pg_dump -U rsvp rsvp > rsvp-db-$(date +%F).sql
```

### Restore

```bash
docker compose down
docker run --rm -v rsvp-reader_rsvp-data:/data -v "$PWD":/backup alpine \
  sh -c "rm -rf /data/* && tar xzf /backup/rsvp-backup-YYYY-MM-DD.tar.gz -C /data && \
         ( [ -f /data/app-backup.db ] && mv /data/app-backup.db /data/app.db || true ) && chown -R 1000:1000 /data"
docker compose up -d
```

For PostgreSQL: `cat rsvp-db-YYYY-MM-DD.sql | docker compose exec -T postgres psql -U rsvp rsvp`
(into an empty database).

---

## Using PostgreSQL

SQLite is fine for most installs. For larger ones:

```ini
# .env
DATABASE_URL=postgres://rsvp:change-me@postgres:5432/rsvp
POSTGRES_PASSWORD=change-me
```

```bash
docker compose --profile postgres up -d
```

Book files are still stored in the `rsvp-data` volume.

---

## Using the reader

| Action | Touch / mouse | Keyboard |
|---|---|---|
| Play / pause, show controls | Tap the centre third | `Space` |
| Pause while held | Press and hold anywhere (≥ 200 ms) | Hold `Space` |
| Start of phrase, then previous phrase | Tap the left third (tap twice for the previous phrase) | `←` |
| Next phrase | Tap the right third | `→` |
| One word back / forward (paused) | ⏮ / ⏭ buttons | `Shift+←` / `Shift+→` |
| Speed | Turn the dial (bottom right) clockwise / counter-clockwise, or mouse wheel over it | `↑` / `↓` (±25 WPM); arrows on the focused dial (±10), `Page Up/Down` (±50) |
| Chapters, bookmarks, settings | Controls at the top (shown when paused) | |
| Close | Back arrow | `Esc` |

Your position is saved when you pause, jump, close the book, switch apps, and every 10 seconds while reading.
Opening the book on another device continues from the start of the sentence where you stopped. Offline, the
position is kept on the device and sent when the connection returns.

Scanned PDFs (images without a text layer) are shown as **No text layer (scanned PDF)**; OCR is not supported.

---

## Development

Requires Node.js 24.7 or newer (uses the built-in `node:sqlite` and `crypto.argon2`).

```bash
npm install
# terminal 1: API server on :8080 (uses ./data)
DATA_DIR=./data SESSION_SECRET=dev-secret-change-me ADMIN_PASSWORD=dev-admin-pass npm run dev:server
# terminal 2: web app with hot reload on :5173 (proxies /api to :8080)
npm run dev:web
```

Tests:

```bash
npm test                    # unit + API integration tests (SQLite)
TEST_DATABASE_URL=postgres://user:pw@localhost:5432/db npm test   # same, against PostgreSQL
npm run build && npm run test:e2e   # end-to-end in headless Chromium (npx playwright install chromium)
```

Project layout:

```
server/            Fastify API, auth, processing (PDF/EPUB → tokens), DB layer and migrations
web/               React front end (Vite); web/src/reader holds the RSVP engine
web/src/i18n/      UI text (en.json) – add a language by adding a file with the same keys
test/, test-e2e/   tests
docs/              reverse proxy examples
```

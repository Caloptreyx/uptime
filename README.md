# Uptime

Self-hosted, distributed uptime monitoring and status page platform built with **Rust (Axum + SQLx)**, **PostgreSQL + TimescaleDB**, **Better Auth** (Server Admin + Organizations RBAC + OIDC/SSO + TOTP 2FA), and **React 19 + Vite + Tailwind CSS v4**.

## Features

- **17 Native Monitor Types**
  - **Web & Synthetic**: HTTP(S) (DNS/TCP/TLS/TTFB phase breakdown + automatic TLS cert inspection & staged expiry alerts), HTTP Keyword, HTTP JSON Path assertions, **Multi-Step Synthetic HTTP** (chained requests with `{{var}}` extraction), **External Status Feed** (Statuspage.io, Instatus, Uptime/UptimeKit)
  - **Network & Protocol**: TCP (optional TLS + banner send/expect), **UDP** (UTF-8 or `hex:` payload/expect), ICMP Ping, **gRPC Health** (`grpc.health.v1.Health/Check`), DNS (`A/AAAA/CNAME/MX/TXT/NS/SRV/CAA` + custom resolver)
  - **Game Servers**: **Minecraft Java** (SLP), **Minecraft Bedrock** (RakNet), **Valve Source / Steam A2S** (CS2, Rust, ARK, TF2, Palworld), **FiveM**
  - **Security & Passive Push**: **Heartbeat / Cron Push** dead-man's switch (`/api/v1/heartbeat/:token`), **SSL/TLS Certificate Expiry**, **Domain Expiry (RDAP)**
- **Distributed Multi-Region Rust Probes (`uptime-probe`)**
  - Persistent WebSocket control plane (`/ws/probe`) with instant monitor assignment push & `TriggerNow`
  - Durable JSONL disk spooling so check results survive server/network outages
  - Multi-region quorum, stale-region awareness, and consecutive failure confirmation to eliminate false positives
- **Customizable Public & Private Status Pages**
  - Visual **Structure & Categories** editor (choose which monitors appear under which collapsible group with live group rollups)
  - **4 Layouts** (`Board`, `Departures`, `Poster`, `Line map`), **7 Color Palettes** (`Forest`, `Dark`, `Slate`, `Terminal`, `Light`, `Minimal Light`, `System`), **3 Bar Styles** (`Bars`, `Ribbon`, `Blocks`), 30/60/90-day history range, 0–6 decimal precision, custom favicon & CSS
  - Custom domains with DNS TXT ownership verification (`Host` / `X-Forwarded-Host`), Argon2id password protection with brute-force lockout, email + HMAC webhook subscribers, `/summary.json`, `/badge.svg`, and `/rss.xml`
- **Multi-Tenant Auth, SSO & Security**
  - **Server Admin** (first registered user automatically promoted) + **Organizations** (`owner`, `admin`, `member`)
  - Generic **OIDC/SSO** (Authentik, Keycloak, Pocket ID, Okta, Entra ID), GitHub & Google OAuth, TOTP 2FA with backup codes, and scoped organization API tokens
- **Alerting, Maintenance & Observability**
  - Discord, Slack, Telegram, HMAC-SHA256 Webhooks (`X-Uptime-Signature`), ntfy, SMTP, **Apprise**, and **Google Chat**
  - Inbound **Prometheus AlertManager v4** webhook receiver & outbound Prometheus `/metrics` endpoint
  - Scheduled maintenance windows with automatic alert suppression & subscriber notices
  - Uptime Kuma, UptimeKit & native declarative JSON importer + GitOps CLI (`uptime export`, `diff`, `apply`, `import`)

---

## Deploy on Coolify (Recommended — 1-Click Docker Compose)

Uptime ships with a dedicated [`docker-compose.coolify.yml`](docker-compose.coolify.yml) using prebuilt container images from GitHub Container Registry (`ghcr.io/caloptreyx/uptime-*`) and Coolify magic variables (auto-generated Postgres password, Better Auth secret, probe token, and domain).

### Option A: Deploy directly from GitHub in Coolify
1. In Coolify, go to **Projects → + Add Resource → Public Repository**.
2. Enter `https://github.com/Caloptreyx/uptime` (branch `main`).
3. Set **Build Pack** to **Docker Compose** and **Docker Compose Location** to `/docker-compose.coolify.yml`.
4. Open the **server** service settings and set your domain (for example `https://uptime.yourdomain.com:4100`).
5. Click **Deploy**.

### Option B: Paste Docker Compose in Coolify
1. In Coolify, go to **Projects → + Add Resource → Docker Compose Empty**.
2. Paste the contents of [`docker-compose.coolify.yml`](docker-compose.coolify.yml).
3. Attach your domain to the `server` service (port `4100`) and click **Deploy**.

> **Custom Status Page Domains on Coolify**: Add additional domains (e.g. `https://status.yourdomain.com:4100`) to the `server` service in Coolify so Traefik provisions TLS and forwards `Host` / `X-Forwarded-Host` to Uptime, then set `status.yourdomain.com` in the Status Page's **Custom Domain** field.

> **Client IPs behind Traefik**: `docker-compose.coolify.yml` sets `TRUSTED_PROXIES=private`, so the server believes `X-Forwarded-For` only from Traefik's private Docker address. Keep it: without it every visitor shares Traefik's IP for the status page password lockout and the sign-in rate limit. If you put a CDN in front (e.g. Cloudflare proxying), add its ranges too, e.g. `private,173.245.48.0/20,...`.

---

## Deploy with Docker Compose, Dokploy, or Portainer

### Docker Compose (Prebuilt Images)

```bash
curl -fsSLO https://raw.githubusercontent.com/Caloptreyx/uptime/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/Caloptreyx/uptime/main/.env.example
cp .env.example .env
# Edit .env: set PUBLIC_URL, POSTGRES_PASSWORD, BETTER_AUTH_SECRET, BOOTSTRAP_WORKER_TOKEN
docker compose up -d
```

Open `http://localhost:4100` (or your `PUBLIC_URL`) and register the first account — it is automatically promoted to **Server Admin** and **Default Workspace Owner**.

### Dokploy / Portainer
1. Create a new **Compose** stack using `docker-compose.yml` from `https://github.com/Caloptreyx/uptime`.
2. Set `PUBLIC_URL`, `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, and `BOOTSTRAP_WORKER_TOKEN` in the stack environment variables.
3. Point your reverse proxy / Dokploy domain to service `server` on port `4100`.

### Build from Source Locally

```bash
cp .env.example .env
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

### Render
A starter [`render.yaml`](render.yaml) Blueprint is included (bring your own Postgres + TimescaleDB connection string via `DATABASE_URL`).

---

## Adding Remote Regional Probes

1. Open **Probes** in the Uptime dashboard and click **Add probe** (choose a region such as `us-east`, `eu-central`, `ap-south`).
2. Run the generated Docker command on any remote VPS or Coolify host:

```bash
docker run -d --restart unless-stopped --name uptime-probe-eu-central \
  -e UPTIME_SERVER_URL="wss://uptime.yourdomain.com/ws/probe" \
  -e UPTIME_WORKER_TOKEN="pgw_..." \
  -e UPTIME_REGION="eu-central" \
  ghcr.io/caloptreyx/uptime-probe:latest
```

Or deploy [`docker-compose.probe.yml`](docker-compose.probe.yml) on Coolify / Docker with `UPTIME_SERVER_URL`, `UPTIME_WORKER_TOKEN`, and `UPTIME_REGION`.

### Several probes in one region

Each probe keeps its own state for every monitor, and the probes of a region are combined into one view of that region:

- The region is healthy while any of its probes sees the target healthy, so one probe with a local network problem cannot mark the region down.
- The region counts as down once all of its probes see the target failing and at least one of them has reached the monitor's failure confirmation count.
- Probes that have not reported within the monitor's freshness window are left out, so an offline probe never hides an outage the others see. Deleting a probe in **Workers** removes its state at once.

A probe can store at most 60 results per monitor within any 60 seconds of check time. Extra results are acknowledged and dropped; normal checks and the replay of a probe's disk spool stay far below that.

## Status Page Custom Domains

A custom domain serves its status page only after you prove you own it:

1. Point the domain at your Uptime server (CNAME or A record) and enter it in the status page settings.
2. Add the TXT record the **Status Pages** list shows: name `_uptime-verify.<your-domain>`, value `uptime-verify=<token>`. Each page gets its own token, and changing the domain issues a new one.
3. Press **Verify domain**. The server looks the record up at that moment (at most 5 checks per page per minute; new records can take a few minutes to appear).

Until then the page stays available at `/status/<slug>`, and feeds, embeds and notification links use that address. Another page can enter the same domain, but only the first page to verify it gets it. Domains connected before v1.0.6 were marked verified on upgrade.

---

## Container Images

| Image | Description |
| :--- | :--- |
| `ghcr.io/caloptreyx/uptime-server:latest` | Rust Axum API server, TimescaleDB migrations, WebSocket probe hub, and React SPA |
| `ghcr.io/caloptreyx/uptime-auth:latest` | Better Auth service (RBAC, Organizations, OIDC/SSO, TOTP 2FA) |
| `ghcr.io/caloptreyx/uptime-probe:latest` | Distributed regional probe agent with durable disk spooling |

---

## Key Environment Variables

| Variable | Service | Description |
| :--- | :--- | :--- |
| `PUBLIC_URL` | `server`, `auth` | Public HTTPS URL (auto-detected from Coolify `SERVICE_URL_SERVER_4100`, Render, Railway; auto-added to CORS/trusted origins). The auth service reads `BETTER_AUTH_URL` first and the server reads `PUBLIC_URL` first; keep them equal if you set both |
| `CORS_ORIGINS` | `server`, `auth` | Extra allowed browser origins, comma-separated; each entry is reduced to its origin (`https://Status.Example.com/app` → `https://status.example.com`) |
| `DATABASE_URL` | `server`, `auth` | PostgreSQL + TimescaleDB connection string |
| `BETTER_AUTH_SECRET` | `auth`, `server` | Random 32+ byte signing secret (`openssl rand -hex 32`). Unset or the `change_me…` example on a fresh install: the auth service generates one and stores it in the `uptime_auth_secret` table. Unset or the example on an install that already has accounts: the old value is kept (two-factor secrets are encrypted with it) and the auth log explains how to rotate |
| `BOOTSTRAP_WORKER_TOKEN` | `server`, `probe` | Token for the bundled global probe worker, which receives every organization's monitors. A weak token (shorter than 32 characters, or the `pgw_change_me…` example) is accepted only on direct connections from private networks (the bundled probe container), never through a reverse proxy. Set a long random value (`echo pgw_$(openssl rand -hex 24)`) on both `server` and `probe`. Changing it replaces the old token (which stops working); unsetting it removes the bootstrap worker |
| `PRIVATE_TARGETS` | `server` | Which organizations may point monitors on shared (global) probes and notification channels at loopback, private or link-local addresses: `admin-orgs` (default, organizations with a Server Admin member), `all` (single-tenant installs) or `none`. Probes enrolled by an organization itself are not restricted |
| `PORT` / `SERVER_BIND` | `server` | HTTP listen port/bind address (default `0.0.0.0:4100`) |
| `OIDC_CLIENT_ID` / `OIDC_DISCOVERY_URL` | `auth` | Enable OIDC/SSO login (Authentik, Keycloak, Pocket ID, Okta, Entra) |
| `TWO_FACTOR_ISSUER` | `auth` | Authenticator app issuer name (default `Uptime`) |
| `METRICS_TOKEN` | `server` | Bearer token for Prometheus `/metrics` (`Authorization: Bearer …`; `?token=` also works but ends up in proxy logs). Unset: `/metrics` answers only clients on private networks (Prometheus on the same Docker network or LAN) and returns 404 to everyone else |
| `METRICS_PUBLIC` | `server` | `true` serves `/metrics` to anyone when `METRICS_TOKEN` is unset (the previous default). The output lists every organization's monitors and workers |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, `SMTP_USERNAME`, `SMTP_PASSWORD` | `server`, `auth` | Optional instance-level SMTP. The server sends status page subscriber mail with it. The auth service sends account verification and password reset mail: with `SMTP_HOST` and `SMTP_FROM` set, email verification and "Forgot password?" are on (see Security notes). Port 465 is implicit TLS; other ports (default 587) require STARTTLS |
| `DISABLE_SIGNUP` | `auth` | `true` makes registration invite-only: only the first account and emails with a pending invitation can sign up. Without SMTP, invited people sign up with SSO or a social login; password sign-up is open only for the first account |
| `STATUS_PAGE_ACCESS_SECRET` | `server` | Optional key for password-protected status page unlock cookies (defaults to `BETTER_AUTH_SECRET`). Values shorter than 32 characters or the `change_me…` example are ignored; with neither usable the server picks a random key at start-up, so visitors re-enter page passwords after a restart |
| `TRUSTED_PROXIES` | `server` | Reverse proxies (IPs/CIDRs, or `private`) whose `X-Forwarded-For` / `X-Real-IP` set the client IP for the status page lockout, sign-in rate limits and the `/metrics` private-network check. Unset: the TCP peer is used. The compose files default to `private` (Traefik/Coolify, nginx on the host) |

See [`.env.example`](.env.example) for the complete list.

### Security notes

- **Secrets.** Set `BETTER_AUTH_SECRET`, `BOOTSTRAP_WORKER_TOKEN` and `POSTGRES_PASSWORD` to random values before exposing an instance. Changing `BETTER_AUTH_SECRET` later signs everyone out and makes existing two-factor enrolments unusable: those users need their 2FA reset and must enrol again.
- **Upgrading an install that ran on the example secret.** The auth service keeps using it so nobody is locked out, and logs a `SECURITY` error on every start until you rotate it (set a new `BETTER_AUTH_SECRET` on both `auth` and `server`).
- **Email verification.** With SMTP configured for the auth service, new password accounts must open an emailed link (valid 1 hour) before they can sign in, and workspace invitations can only be opened, accepted or declined from a verified address. This includes the first account of a fresh install, so test the SMTP settings first. The first start with SMTP marks every existing account as verified, once (recorded in the `uptime_auth_email_verification` table). Accounts created by password while SMTP was off afterwards verify by email when they next sign in (the sign-in page offers a new link). The auth log says at startup whether verification is on.
- **Password reset.** With SMTP configured, the sign-in page offers **Forgot password?**. The emailed link works once and expires after 30 minutes, and the request page gives the same answer whether or not an account uses the address. Limits:
  - Each address gets at most 3 reset mails an hour; further requests get the same answer and no mail.
  - Each client IP can make 10 reset requests an hour (and, through Better Auth's own limiter, 3 a minute) and 20 link checks or new-password submissions per 15 minutes, then gets 429.
  - The limits are kept in the `uptime_auth_reset_limits` table, keyed by client IP and a hash of the address, so every auth replica shares them.

  Setting the new password signs the account out on every device, marks its email address verified, and sends a "your password was changed" notice. Without SMTP the link is hidden and the reset endpoints are off.
- **`/metrics`.** Without `METRICS_TOKEN` it is served only to private-network clients. Docker's userland proxy (IPv6 or hairpin connections to a published port) makes outside clients appear to come from the Docker gateway, so set `METRICS_TOKEN` when port 4100 is published to the internet.
- **`TRUSTED_PROXIES=private` with a published port.** The compose default trusts forwarding headers from private addresses. When clients reach port 4100 directly (no reverse proxy in front), set `TRUSTED_PROXIES=` (empty) so nobody connecting through the Docker gateway can choose their own client IP.
- **API tokens.** Roles are `member`, `admin` and `owner`; a token never exceeds its creator's current role and stops working when the creator leaves the organization or is banned. Tokens cannot create other tokens.

### One server replica

Run **one** `server` container per installation. The probe hub (the live WebSocket connections of your probes) lives in that process: with several replicas, a monitor created, edited or triggered through one replica reaches only the probes connected to that same replica, until they reconnect. Several `auth` replicas are fine.

- **Restarts and rolling deploys** are safe. The background watchers (overdue heartbeats, maintenance windows, pruning old status page unlock attempts) run only in the replica that holds a Postgres advisory lock, so a short overlap during a deploy does not run them twice.
- **Connection poolers.** That lock is held by a dedicated session, so `DATABASE_URL` must reach Postgres directly or through a pooler in **session** mode. Behind PgBouncer in transaction mode the lock is unreliable and the watchers can run in two replicas at once.

---

## HTTP API

The dashboard, the CLI and your scripts share one JSON API. Authenticate with an organization API token (`Authorization: Bearer pgk_...`, created under **Security & API**). Every endpoint, with the details of monitor history, channel usage and maintenance windows, is in [`docs/api.md`](docs/api.md).

## Local Development

```bash
# 1. Start TimescaleDB (expose port 5439 locally if developing outside Docker)
docker run -d --name uptime-dev-db -p 127.0.0.1:5439:5432 \
  -e POSTGRES_USER=pulsegrid -e POSTGRES_PASSWORD=pulsegrid_dev -e POSTGRES_DB=pulsegrid \
  timescale/timescaledb:latest-pg17

# 2. Start Better Auth service (port 4101)
cd services/auth && pnpm install && pnpm dev

# 3. Start Rust API Server (port 4100)
cargo run -p pulsegrid-server

# 4. Start Rust Probe Agent
UPTIME_WORKER_TOKEN=pgw_dev_local_probe_token_change_me cargo run -p pulsegrid-probe

# 5. Start React/Vite Dev UI (port 5173)
cd web && pnpm install && pnpm dev
```

## License

MIT — see [LICENSE](LICENSE).

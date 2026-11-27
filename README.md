# PulseGrid

High-performance, self-hostable distributed uptime monitoring and status page platform built with **Rust (Axum + SQLx)**, **PostgreSQL + TimescaleDB**, **Better Auth** (Server Admin + Organizations RBAC), and **React 19 + Vite + Tailwind CSS v4**.

## Highlights

- **16 Native Monitor Types**
  - **Web & Synthetic**: HTTP(S) (DNS/TCP/TLS/TTFB phase breakdown), HTTP Keyword, HTTP JSON Path assertions, **Multi-Step Synthetic HTTP** (chained requests with `{{var}}` extraction from JSON/header/regex)
  - **Network & Protocol**: TCP (optional TLS + send/expect banner), **UDP** (UTF-8 or `hex:` payload/expect), ICMP Ping, **gRPC Health** (`grpc.health.v1.Health/Check`), DNS (`A/AAAA/CNAME/MX/TXT/NS/SRV/CAA` + custom resolver)
  - **Game Servers**: **Minecraft Java** (SLP), **Minecraft Bedrock** (RakNet), **Valve Source / Steam A2S** (CS2, Rust, ARK, TF2, Palworld), **FiveM**
  - **Security & Passive Push**: **Heartbeat / Cron Push** dead-man's switch (`/api/v1/heartbeat/:token`), **SSL/TLS Certificate Expiry**, **Domain Expiry (RDAP)**
- **Distributed Rust Probe Agents (`pulsegrid-probe`)**
  - Persistent WebSocket control plane (`/ws/probe`) with instant monitor assignment push & `TriggerNow`
  - Durable JSONL disk spooling so check results survive server/network outages
  - Multi-region quorum & consecutive failure confirmation to eliminate false positives
- **Better Auth RBAC, OIDC/SSO & TOTP 2FA**
  - **Server Admin** (`admin` plugin — first registered user automatically promoted): instance-wide user directory, promote/demote, ban/unban, organization overview, and Global Shared Probes
  - **Organizations** (`organization` plugin): multi-tenant workspaces with `owner`, `admin`, and `member` roles + invitations
  - **OIDC/SSO & TOTP 2FA**: Generic OIDC/OAuth2 (`OIDC_*` / `OIDC_PROVIDERS_JSON`), GitHub & Google social login, optional password-auth disable, authenticator-app QR setup + backup codes, and scoped organization API tokens (`pgk_...`)
- **Unified PostgreSQL + TimescaleDB Storage**
  - Relational tables + `check_results` hypertable with automatic 90-day retention policy
- **Public Status Pages, Maintenance & Integrations**
  - `/status/:slug`, `/status/:slug/summary.json`, `/status/:slug/badge.svg`, `/status/:slug/rss.xml`, custom status page domains (`Host` / `X-Forwarded-Host`), per-page accent/logo/footer/custom CSS theming
  - Scheduled maintenance windows with automatic alert suppression (`maintenance` status) and automated email subscriber notifications with one-click unsubscribe links
  - Notifications: Discord, Slack, Telegram, HMAC-SHA256 Webhooks, ntfy, SMTP
- **Observability, Migration & GitOps CLI (`pulsegrid`)**
  - Prometheus `/metrics` exposition endpoint (optional `METRICS_TOKEN` protection)
  - Uptime Kuma, UptimeKit & PulseGrid JSON import/export with dry-run preview (UI + API + CLI)
  - Declarative GitOps/Terraform-style config sync (`pulsegrid export`, `pulsegrid diff`, `pulsegrid apply --prune`, `pulsegrid import`)

## Quick Start (Docker Compose)

```bash
cp .env.example .env
docker compose up -d --build
```

Open `http://localhost:4100` and register the first user (automatically promoted to **Server Admin** and **Default Workspace Owner**).

## Local Development

```bash
# 1. Start TimescaleDB
docker compose up -d timescaledb

# 2. Start Better Auth service (port 4101)
cd services/auth && pnpm install && pnpm dev

# 3. Start Rust API Server (port 4100)
cargo run -p pulsegrid-server

# 4. Start Rust Probe Agent
PULSEGRID_WORKER_TOKEN=pgw_dev_local_probe_token_change_me cargo run -p pulsegrid-probe

# 5. Start React/Vite Dev UI (port 5173)
cd web && pnpm install && pnpm dev
```

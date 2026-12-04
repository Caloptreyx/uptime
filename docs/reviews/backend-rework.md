# Backend review and rework (v1.0.5)

Audit of the Rust backend (`crates/server`, `crates/probe`, `crates/shared`, `crates/cli`) and the Better Auth service (`services/auth`) at v1.0.4 (`fa41058`), followed by a refactor and fixes on branch `Xylo01/backend-rework` (v1.0.5). The follow-ups the owner decided on were done in v1.0.6 (branch `Xylo01/uptime-1.0.6`); those rows say so.

- **Locations** (`file:line`) point at **v1.0.4**, where the finding was made. The **Fixed in** column names the file in the new layout.
- **Status:** **Fixed**, **Partial**, **Open**, or **Accepted** (the owner chose to document the limit instead of changing the code).

## Summary

| Severity | Found | Fixed | Partial | Open | Accepted |
|---|---|---|---|---|---|
| Critical | 1 | 1 | 0 | 0 | 0 |
| High | 11 | 11 | 0 | 0 | 0 |
| Medium | 25 | 25 | 0 | 0 | 0 |
| Low | 33 | 32 | 0 | 0 | 1 |

Findings that were reported by more than one audit area are counted once.

## New layout

`crates/server/src`:

| Module | Contents |
|---|---|
| `main.rs`, `state.rs`, `config.rs`, `error.rs` | Boot, shared `AppState`, environment config, the one `ApiError` type |
| `auth/` | `AuthContext` extractor and roles (`mod.rs`), API tokens (`api_token.rs`), Better Auth reverse proxy (`proxy.rs`) |
| `client_ip.rs`, `crypto.rs` | Client IP behind trusted proxies; token generation, SHA-256 and constant-time compare (previously three copies) |
| `routes/` | Thin HTTP handlers, one file per area. `status_pages/` is split into `manage`, `maintenance`, `public`, `subscribers`, `feeds` and `html` (was one 2,760-line file). The old `import_export.rs` is split into `tokens.rs` and `config_sync.rs`; `monitors.rs` into `monitors.rs`, `groups.rs` and `heartbeat.rs` |
| `services/` | Domain logic: `checks` (result ingest, quorum, incidents), `maintenance`, `heartbeats`, `notify`, `outbound` (SSRF-guarded HTTP), `probe_hub`, `declarative` (import/export formats), `rate_limit` |
| `repositories/` | `ownership::require_owned`, used by every handler that takes a row id: 404 for missing rows and for rows in other organizations (was "look up `org_id`, then 403", repeated 16 times) |
| `workers/` | The background loops (heartbeat watcher, maintenance watcher, attempt pruning) behind a Postgres leader lock |

Other refactors:
- `AuthContext::active_org(role)` replaces the `active_org_id()` + `require_org_role()` pair (24 call sites).
- Services take `&AppState` instead of four separate handles.
- Monitor limits and defaults live once in `crates/shared/src/monitor.rs`, and are used by create, update, `config/apply` and all importers.
- `pulsegrid_shared::net::is_public_ip` is the one definition of an internal address, shared by the server and the probe.

## Critical

| # | Finding | Location (v1.0.4) | Fix | Fixed in | Status |
|---|---|---|---|---|---|
| C1 | The shipped bootstrap worker token (`pgw_change_me_local_probe_token`) let anyone connect to `/ws/probe` as a global worker. That exposed every organization's monitor configs, including headers and credentials, and allowed forged results. Changing the token never revoked the old one. | `main.rs:57-77`, `config.rs:141`, `hub.rs:246`, `docker-compose.yml:74,99` | A weak token (placeholder, or shorter than 32 characters) is accepted only from a direct private-network connection with no forwarding headers. The env-managed worker is one `bootstrap` row: rotating the token updates it in place and old placeholder rows are revoked. Startup warns when the token is weak. Migration `0005`. | `services/probe_hub.rs`, `routes/probe_ws.rs`, `main.rs` | Fixed |

## High

| # | Finding | Location (v1.0.4) | Fix | Fixed in | Status |
|---|---|---|---|---|---|
| H1 | Any org member could aim the shared (global) probes at internal hosts (cloud metadata, the auth service, Postgres) and read the responses back through JSON assertion errors and synthetic variable extraction. | `hub.rs:306-334`, `probe/checks/http.rs:284,315`, `probe/checks/synthetic.rs:37` | New `PRIVATE_TARGETS` policy (default `admin-orgs`). Assignments carry `restrict_private_targets`. When it is set, the probe resolves, filters and connects only to public addresses for every check type, and re-checks redirects. Assertion errors no longer echo response data. The JSON paths `$`/`$.` are rejected. Old shared probes without the `egress_guard` capability are not given restricted monitors. | `probe/checks/egress.rs` + every check, `services/probe_hub.rs`, `shared/monitor.rs` | Fixed |
| H2 | Notification channels (webhook, ntfy, apprise, Slack, Discord, Google Chat, SMTP) could reach internal addresses, and `test_channel` reflected status codes and errors back (an internal port scanner). | `notify.rs:415-709`, `channels.rs:174,261`, `main.rs:80` | Sends go through `services::outbound`: a guarded client with a public-only DNS resolver, re-checked redirects and IP-literal pre-checks, for organizations that `PRIVATE_TARGETS` does not allow. SMTP connects to a checked address. `test_channel` returns only coarse results. Internal destinations are rejected when saved. | `services/outbound.rs`, `services/notify.rs`, `routes/channels.rs` | Fixed |
| H3 | `/metrics` was public by default, showing every tenant's monitor names, ids, latencies and workers, plus an unauthenticated heavy query. | `metrics.rs:90` | Without `METRICS_TOKEN`, only private-network clients are served (Prometheus in the same Docker network keeps working). `METRICS_PUBLIC=true` restores the old behaviour. | `routes/metrics.rs` | Fixed |
| H4 | The placeholder `BETTER_AUTH_SECRET` was used as given, including as the status page unlock-cookie key, so unlock cookies could be forged. | `auth.ts:72-78`, `config.rs:171-189`, `docker-compose.yml:25,70` | The auth service generates and stores a random secret on fresh installs. Existing installs keep their secret (TOTP secrets are encrypted with it) and log a rotation warning. The server never uses a weak value for status page cookies. Compose no longer defaults to the placeholder. | `services/auth/src/auth.ts`, `config.rs` | Fixed |
| H5 | Status page password lockout could be bypassed with concurrent requests (read-then-write counter). | `status_pages.rs:1960-2024` | Each attempt is counted atomically (`INSERT … ON CONFLICT … RETURNING`) before Argon2 runs. There is also a page-wide cap. | `routes/status_pages/public.rs` | Fixed |
| H6 | Anyone could subscribe any email address or webhook with no confirmation and no limits: mail spam through the org's SMTP, request reflection, and a slow serial fan-out. | `status_pages.rs:2086-2181`, `0001_initial.sql:181`, `notify.rs:236` | Email double opt-in (the confirm link is a GET page with a POST form). Per-IP rate limit, per-page caps and length limits. Bounded-concurrency delivery with short timeouts. Migration `0007`. | `routes/status_pages/subscribers.rs`, `services/notify.rs`, `services/rate_limit.rs` | Fixed |
| H7 | A worker's old connection could unregister its new one (rolling restarts), leaving it unsynced and shown offline. | `hub.rs:40-46,274` | Sessions are keyed by connection id; a worker goes offline only when its last session ends. | `services/probe_hub.rs` | Fixed |
| H8 | One stalled worker blocked monitor create/update/delete/trigger for every tenant (`send().await` on a bounded channel inside request handlers). | `hub.rs:52-69` | `try_send` everywhere; a full or closed session is dropped. Syncs go only to workers of the affected org and global workers. | `services/probe_hub.rs` | Fixed |
| H9 | The probe spool stopped draining for good after a disconnect, and unacked live batches were lost. | `probe/main.rs:189-211,335` | In-flight batches are tracked with their contents, re-spooled at session end and resent after 60 s. The spool is rewritten atomically and capped on append. | `probe/spool.rs`, `probe/main.rs` | Fixed |
| H10 | The server acked batches it failed to store, so the probe deleted them (data loss during DB trouble). | `hub.rs:258`, `engine.rs:147-183` | `ingest_check_results` returns a `Result`; a DB error means no Ack. Ingest is idempotent per result id, so resends are not double counted. | `services/checks.rs`, `routes/probe_ws.rs` | Fixed |
| H11 | AlertManager incidents linked to a monitor were resolved by that monitor's next healthy check and absorbed its real outages. | `engine.rs:557,694`, `monitors.rs:787` | Auto-incident queries require `integration_id IS NULL`. | `services/checks.rs`, `routes/monitors.rs` | Fixed |

## Medium

| # | Finding | Location (v1.0.4) | Fix | Status |
|---|---|---|---|---|
| M1 | Changing a status page password did not revoke unlock cookies (the fingerprint was a constant Argon2 prefix). | `status_pages.rs:386-388` | The cookie MAC covers the whole hash. | Fixed |
| M2 | Auth proxy path traversal (`/api/auth/%2e%2e/…`) reached internal auth-service routes. | `auth.rs:340-345` | Raw and encoded dot segments are rejected, and the upstream path must stay under `/api/auth/`. | Fixed |
| M3 | Email ownership is never verified, which weakens invite-only signup and invitations. | `auth.ts:225-266` | v1.0.6: with `SMTP_HOST` and `SMTP_FROM` set, the auth service sends verification mail, password sign-in needs a verified address and invitations need one too (`requireEmailVerificationOnInvitation`). Existing accounts are marked verified once, the first time it is turned on. Without SMTP, invite-only instances accept a password sign-up only for the first account; SSO and social sign-ups still need a pending invitation. Password reset by email (also v1.0.6) lets the owner of an address take back an account someone else registered with it. | Fixed |
| M4 | The SSE stream kept sending org events after a ban, removal or token deletion. | `api/mod.rs:88-125` | Access is re-validated every 60 s and the stream ends on failure. A `resync` event is sent on lag. | Fixed |
| M5 | Subscriber webhook SSRF through DNS names and redirects (the check looked at literal IPs only). | `status_pages.rs:2385-2427` | Subscriber webhooks always use the guarded client. | Fixed |
| M6 | Argon2 ran on async worker threads with no limit (unauthenticated DoS). | `status_pages.rs:373-380` | `spawn_blocking` behind a semaphore; 429 when it is full. | Fixed |
| M7 | Custom domains: IP literals were accepted and ownership is never verified. | `status_pages.rs:474-538` | IP literals and all-numeric TLDs are rejected. v1.0.6: a domain serves its page, and appears in public links, only after a DNS TXT check (`_uptime-verify.<domain>` = `uptime-verify=<token>`, a new token whenever the domain changes; `POST /api/v1/status-pages/{id}/verify-domain`). Only verified domains are unique, so an unverified claim cannot block the real owner. Migration `0008` marks existing domains verified. | Fixed |
| M8 | Public status endpoints (page, summary, badge, RSS, HTML) re-ran a 90-day raw aggregation on every request. | `status_pages.rs:1536-1592` | Per-page in-memory cache (20 s, single-flight), cleared on admin writes. | Fixed |
| M9 | "Check now" had no rate limit and was sent to every connected worker, including other tenants' workers. | `monitors.rs:807-829`, `hub.rs:63-70` | 10 s per-monitor cooldown (429), sent only to workers assigned the monitor. The probe drops duplicate triggers. | Fixed |
| M10 | Heartbeat push: no body or rate limit, and the body could fake certificate data (`days_remaining`) to fire SSL alerts. | `monitors.rs:890-957`, `engine.rs:58-76` | 16 KiB body limit, the body is stored namespaced (`{msg, payload}`), duration is validated, sub-second repeats are ignored, and certificate data is read only from TLS checks. | Fixed |
| M11 | Switching a monitor to heartbeat marked it down at once; `config/apply` could leave it without a push token. | `monitors.rs:714-721`, `import_export.rs:370-391` | One update helper resets `last_heartbeat_at` and assigns the token. | Fixed |
| M12 | `config/apply --prune` left the deleted monitors' auto-incidents open forever. | `import_export.rs:435-441` | One shared delete helper closes them in the same transaction. | Fixed |
| M13 | Members could read credentials embedded in channel URLs (Slack, Discord and Google Chat webhooks, apprise URLs, ntfy topics). | `channels.rs:40,149` | Masked for callers below Admin. | Fixed |
| M14 | AlertManager label dumps and generator URLs were sent to anonymous public subscribers. | `alertmanager.rs:426,560-585` | Subscribers get the title and a fixed sentence. | Fixed |
| M15 | AlertManager timeline inserts used a column that does not exist (`author_name`), so no updates were stored. | `alertmanager.rs:315,363,399` | Correct columns; errors are logged. | Fixed |
| M16 | Disabling a monitor's only attached channel sent its alerts to every org channel. | `notify.rs:66-74` | Disabled attachments mute; the org-wide fallback applies only when nothing is attached. | Fixed |
| M17 | A deleted worker kept receiving assignments (with secrets) while it only sent heartbeats. | `workers.rs:162`, `hub.rs:219-229` | `delete_worker` disconnects it; every frame type checks that the worker still exists. | Fixed |
| M18 | The probe's own clock decided region freshness, and future timestamps froze a region. | `engine.rs:260,352` | `checked_at` is clamped to now and freshness uses the server clock. | Fixed |
| M19 | Results were not checked against what the worker was assigned (heartbeat monitors, other regions, the region name `heartbeat`). | `hub.rs:230-246`, `engine.rs:147` | One SQL predicate for assignment and acceptance; the region `heartbeat` is rejected. | Fixed |
| M20 | No size limits on probe frames, batches, errors or metadata. | `hub.rs:115` | 1 MiB frames, 500 results per batch, error and metadata truncated. v1.0.6: at most 60 stored results per monitor and worker within ±30 s of a result's `checked_at` (one query per batch; dropped results are acknowledged and logged). Normal checks and spool replays, which keep their original timestamps, stay far below it. | Fixed |
| M21 | The probe read response bodies with no limit (OOM on a shared probe). | `probe/checks/http.rs:198`, `synthetic.rs:94`, `fivem.rs:38`, `external_status.rs:49`, `rdap.rs:39` | Shared 1 MiB capped reader. | Fixed |
| M22 | A single check had no total time limit (about 30 minutes possible), starving shared probes. | `probe/checks/mod.rs:73-87`, `scheduler.rs:91-104` | Per-attempt cap (synthetic: one timeout per step), retries bounded by the interval, duplicate triggers dropped. | Fixed |
| M23 | Dead WebSocket connections were never detected on either side. | `hub.rs:176`, `probe/main.rs:297` | Pings every 15 s, idle timeout of 45 s, non-blocking flush with spool fallback. | Fixed |
| M24 | Leaving maintenance could overwrite a status that ingest had just written, causing duplicate DOWN alerts. | `engine.rs:954-990` | Per-monitor advisory lock and `WHERE status = 'maintenance'`. | Fixed |
| M25 | The `read` token role granted write access. | `import_export.rs:92` | Rejected with 400 (the UI never offered it). | Fixed |

## Low

| # | Finding | Location (v1.0.4) | Status |
|---|---|---|---|
| L1 | An API token could mint longer-lived tokens. | `import_export.rs:72-140` | Fixed: token callers cannot create tokens |
| L2 | Two simultaneous first signups could both become server admin. | `auth.ts:240-251` | Fixed: advisory lock in the after hook |
| L3 | The auth proxy passed client `X-Forwarded-Host`/`-Proto` and hop-by-hop headers. | `auth.rs:349-392` | Fixed |
| L4 | Token auth ignored `banExpires`. | `auth.rs:197` | Fixed |
| L5 | `/health` returned raw DB error text. | `api/mod.rs:53` | Fixed |
| L6 | Group parent not checked against the org on update; cycles allowed. | `monitors.rs:1110-1120` | Fixed |
| L7 | `config/apply`/import used different limits than create/update. | `import_export.rs:344,1266` | Fixed: shared limits |
| L8 | Imported regions were not normalized (never matched a worker). | `import_export.rs:1271` | Fixed |
| L9 | No cap on heartbeat interval/grace; the watcher deadline could overflow. | `shared/monitor.rs`, `engine.rs:1067` | Fixed |
| L10 | Duplicate monitor names silently broke `config/apply`. | `import_export.rs:328-331` | Fixed: 409 naming the duplicates |
| L11 | ICMP host starting with `-` was read as a `ping` option; the child process outlived the timeout. | `probe/checks/icmp.rs:14-21` | Fixed: validation, `--`, `kill_on_drop` |
| L12 | CLI exports (with credential headers) were written world-readable. | `cli/main.rs:145` | Fixed: 0600 |
| L13 | `X-Forwarded-Host` was trusted from any client for custom-domain lookup. | `status_pages.rs:1801-1823` | Fixed: only from `TRUSTED_PROXIES` peers |
| L14 | Org-wide maintenance and monitor-less incidents appeared on every status page with foreign monitor ids. | `status_pages.rs:1684-1718` | Fixed: scoped to the page |
| L15 | A page maintenance window with no monitors silenced the whole organization. | `status_pages.rs:1255-1268` | Fixed (migration `0006` repairs future windows) |
| L16 | Duplicate maintenance start/end notifications. | `engine.rs:901-906,1001` | Fixed: conditional flag flips |
| L17 | Same-named sections swapped monitors. | `status_pages.rs:1057,1649` | Fixed: match by id first |
| L18 | Failed unlock counts never expired. | `status_pages.rs:1987-1996` | Fixed: window reset plus pruning |
| L19 | Page create and structure were not one transaction. | `status_pages.rs:637-718` | Fixed |
| L20 | Unsubscribe deleted on GET (mail scanners unsubscribed people). | `status_pages.rs:2185-2241` | Fixed: GET page plus POST; `List-Unsubscribe` headers |
| L21 | Notifications: no retries, DB errors dropped. | `notify.rs:72-108` | Fixed: backoff retries, logging |
| L22 | No limit on alerts per AlertManager request. | `alertmanager.rs:275` | Fixed: 1 MiB body, 1,000 alerts, 100 new incidents per request |
| L23 | Webhook signatures could be replayed. | `notify.rs:513-520` | Fixed: `timestamp` and `delivery_id` inside the signed body |
| L24 | Channel secrets (Telegram bot token, webhook URLs) ended up in logs. | `notify.rs:104,460` | Fixed: `without_url()` |
| L25 | Long monitor names made Discord and Telegram reject alerts. | `notify.rs:404` | Fixed: character-safe truncation |
| L26 | AlertManager resolve/escalate left `updated_at` unchanged. | `alertmanager.rs:308,357` | Fixed |
| L27 | Incident validation was inconsistent (severity on update, `acknowledged_at` on create). | `incidents.rs:158,258` | Fixed |
| L28 | Probe spool: unbounded while offline, full-file reads, non-atomic rewrite. | `probe/spool.rs` | Fixed |
| L29 | DOWN alert repeated on Degraded↔Down flapping. | `engine.rs:605` | Fixed |
| L30 | Certificate/domain expiry off by up to a day (12 h left was "expired"). | `probe/checks/tls.rs:83`, `rdap.rs:82` | Fixed |
| L31 | SSL alert spam when regions saw different certificates; SSL alerts during maintenance; RDAP results read as SSL data. | `engine.rs:286-300` | Fixed |
| L32 | Workers in the same region overwrite each other's region state. | `0001_initial.sql:65`, `engine.rs:241` | Fixed in v1.0.6: state per monitor, region and worker (migration `0009`); quorum works on per-region views of the fresh workers; deleting a worker removes its state |
| L33 | Multiple replicas duplicate watcher work; the hub is per replica. | `engine.rs`, `hub.rs` | Accepted: leader lock for watchers; one server replica is the supported setup, documented in the README with the session-mode Postgres requirement. No LISTEN/NOTIFY |

## Breaking changes

Each one is limited to what the fix needs.

1. **`/metrics`** without `METRICS_TOKEN` is served only to private-network clients. Public scrapers need a token, or `METRICS_PUBLIC=true`.
2. **`BOOTSTRAP_WORKER_TOKEN`:**
   - A weak or placeholder token works only from a direct private-network connection (the bundled compose probe keeps working).
   - Rotating it revokes the old token.
   - Unsetting it removes the bootstrap worker.
   - On Coolify the magic variable is now `SERVICE_PASSWORD_64_WORKERTOKEN`, so the bundled worker's token rotates once on the next deploy (server and probe together).
3. **`PRIVATE_TARGETS`** (default `admin-orgs`): organizations without a server-admin member can no longer reach private or internal addresses through shared probes or notification channels. Single-user and operator-owned installs are unaffected. `PRIVATE_TARGETS=all` restores the old behaviour.
4. **Shared probes older than v1.0.5** are not given monitors that need the egress guard. Upgrade remote global probes.
5. **New email subscribers** must confirm by email. Organizations without SMTP can no longer take email subscriptions.
6. **Status page unlock cookies** issued before the upgrade stop working once. Installs with no strong secret ask again after each restart; set `STATUS_PAGE_ACCESS_SECRET`.
7. **API changes:**
   - Token role `read` returns 400.
   - Token-authenticated `POST /api/v1/tokens` returns 403.
   - Trigger returns 429 during cooldown and 409 when no worker runs the monitor.
   - `config/apply` returns 409 on ambiguous duplicate names.
   - Monitor tags are lowercased (at most 48 characters, 32 per monitor).
   - Other organizations' ids return 404 instead of 403.
   - `test_channel` errors are coarse.
   - `/health` errors have no `error` text.
   - A status page maintenance window with no monitors selected covers that page's monitors at creation time; it returns 400 if the page has none. The dashboard labels this "Monitors on this page".

In v1.0.6:

8. **SMTP turns on email verification.** The compose files now pass `SMTP_*` to the auth service too. Instances with SMTP set: new password accounts confirm their address before signing in, and invitations need a verified address. Existing accounts are marked verified once.
9. **Invite-only without SMTP:** invited people can no longer register with a password; they use SSO or a social login.
10. **Custom domains:** a domain set or changed after the upgrade (in the UI or the API) serves nothing until `POST /api/v1/status-pages/{id}/verify-domain` succeeds. Create and update no longer return 409 for a domain another page entered but never verified; the 409 comes from the verify step.
11. **Region state:** monitor detail `regions[].consecutive_failures` is 0 while any fresh worker in the region is healthy, else the highest count among its workers. Migration `0009` drops region state left behind by deleted workers.

## Owner decisions

Decided on 2026-12-04 and done in v1.0.6:

- **Email verification for invitations (M3): yes.** With SMTP, Better Auth email verification and `requireEmailVerificationOnInvitation` are on. Without SMTP, invite-only instances allow password sign-up only for the first account.
- **Custom domain ownership (M7): yes.** DNS TXT verification with a `custom_domain_verified_at` column; existing domains are backfilled as verified.
- **Page-wide unlock cap:** kept at 100 failures in 15 minutes.
- **Subscriber limits:** kept (10 subscribe attempts per hour per IP; 100 webhooks, 500 pending emails and 50,000 subscribers per page). No challenge for webhook subscribers.
- **`BOOTSTRAP_WORKER_TOKEN` unset:** keeps deleting the bootstrap worker.
- **Multiple replicas:** single-replica is documented (README, "One server replica"); no LISTEN/NOTIFY.
- **Per-worker region state (L32):** done.
- **Password reset by email: yes** (asked for after the M3 change, so the owner of an address can recover an account someone else registered with it). Better Auth's reset flow with SMTP: single-use links that expire after 30 minutes, the same answer for known and unknown addresses, limits per IP and per address in Postgres (`uptime_auth_reset_limits`), all sessions revoked on reset, the address marked verified, and a "password changed" notice. Without SMTP the dashboard hides the link.
- **TimescaleDB daily continuous aggregate** for uptime bars: not done; public status endpoints are already cached (M8).

## Verification

- CI (`.github/workflows/ci.yml`) runs `cargo test --workspace`, the auth and web typecheck and build, and the auth service tests (`services/auth/test`, `node:test` through `tsx`) on every push to the PR.
- No Rust was compiled on the development VM.
- The new tests are unit tests next to the code they cover: egress decisions, URL and IP classification, the lockout decision, cookie revocation, the proxy path check, metrics access, the token roles, subscriber validation, the spool recovery and the hub session and trigger logic.
- The password reset tests run Better Auth with the production reset options on an in-memory database. They cover: the same answer for known and unknown addresses, single use, expiry, session revocation, the per-address limit (same answer, no mail) and the per-IP limits (429).

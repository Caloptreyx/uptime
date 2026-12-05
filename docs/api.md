# Uptime HTTP API

The dashboard uses the same API as scripts, the CLI and Terraform. Everything under `/api/v1`
answers JSON.

## Authentication and organization

- **Browser session:** the `better-auth.session_token` cookie that `/api/auth/*` sets on sign-in.
- **API token:** `Authorization: Bearer pgk_...`, created under **Security & API**. A token belongs
  to one organization and carries a role (`member`, `admin` or `owner`).
- **Organization:** a session works in its active organization. Send `X-Organization-Id: <id>` to
  pick another organization you belong to.
- **Roles:** reading is open to every member; writes that change shared setup (status pages,
  maintenance, channels, probes, tokens) need `admin`. Ids of rows in another organization answer
  `404`, the same as ids that do not exist.
- **Errors:** an error answers `{"error": "<message>"}` with a 4xx or 5xx status.

## Endpoints

| Method | Path | What it does |
|---|---|---|
| GET | `/api/v1/me` | The signed-in user, their organizations and role |
| GET | `/api/v1/events` | Server-sent events: monitor state changes for the dashboard |
| GET | `/api/v1/overview` | Counts for the overview: monitors by state, open incidents, probes, 24h uptime |
| GET, POST | `/api/v1/monitors` | List monitors (with 24h uptime and latency), create a monitor |
| GET | `/api/v1/monitors/history` | Check history of every monitor in slots, see below |
| POST | `/api/v1/monitors/import` | Import monitors (Uptime Kuma, UptimeKit, native JSON) |
| GET, PATCH, DELETE | `/api/v1/monitors/{id}` | Monitor detail (checks, regions, daily bars, latency), update, delete |
| POST | `/api/v1/monitors/{id}/trigger` | Run a check now (10 s cooldown) |
| GET, POST | `/api/v1/groups` | Monitor groups |
| PATCH, DELETE | `/api/v1/groups/{id}` | Rename, reorder or delete a group |
| GET, POST | `/api/v1/tags` | Coloured tags |
| DELETE | `/api/v1/tags/{id}` | Delete a tag |
| GET | `/api/v1/config/export` | Export monitors as a declarative document |
| POST | `/api/v1/config/apply` | Apply a declarative document (optionally pruning) |
| GET, POST | `/api/v1/tokens` | API tokens |
| DELETE | `/api/v1/tokens/{id}` | Revoke a token |
| GET, POST | `/api/v1/heartbeat/{token}` | Heartbeat push for a heartbeat monitor (no auth: the token is the secret) |
| GET, POST | `/api/v1/workers` | Probes; creating one returns its token once |
| DELETE | `/api/v1/workers/{id}` | Revoke a probe |
| GET, POST | `/api/v1/incidents` | Incidents; declare one by hand |
| GET, PATCH | `/api/v1/incidents/{id}` | Incident with its updates; change title or severity |
| POST | `/api/v1/incidents/{id}/updates` | Post an update (`investigating`, `identified`, `monitoring`, `acknowledged`, `resolved`) |
| GET, POST | `/api/v1/channels` | Notification channels |
| PATCH, DELETE | `/api/v1/channels/{id}` | Rename, enable or disable, delete a channel |
| POST | `/api/v1/channels/{id}/test` | Send a test notification |
| GET | `/api/v1/channels/{id}/monitors` | Monitors that alert through a channel, see below |
| GET, POST | `/api/v1/integrations/alertmanager` | Prometheus Alertmanager receivers |
| DELETE | `/api/v1/integrations/alertmanager/{id}` | Delete a receiver |
| POST | `/api/v1/integrations/alertmanager/webhook` | Alertmanager webhook ingest (receiver token) |
| GET, POST | `/api/v1/maintenance` | Maintenance windows of the organization; schedule one, see below |
| PATCH, DELETE | `/api/v1/maintenance/{id}` | Edit or delete a window, see below |
| GET, POST | `/api/v1/status-pages` | Status pages |
| PATCH, DELETE | `/api/v1/status-pages/{id}` | Update or delete a status page |
| PUT | `/api/v1/status-pages/{id}/monitors` | Replace a page's monitors |
| GET, PUT | `/api/v1/status-pages/{id}/structure` | A page's sections and their monitors |
| POST | `/api/v1/status-pages/{id}/verify-domain` | Check the custom domain's TXT record |
| POST | `/api/v1/status-pages/{id}/maintenance` | Schedule a window shown on this page |
| GET | `/api/v1/status-pages/{id}/subscribers` | A page's subscribers |
| DELETE | `/api/v1/status-pages/{id}/subscribers/{sub_id}` | Remove a subscriber |
| GET | `/api/v1/status-pages/preview/{slug}` | The public payload of a page in your organization, published or not |
| GET | `/api/v1/public/status/{slug}` | Public payload of a published page (no auth) |
| GET | `/api/v1/public/status-by-host` | Public payload for a verified custom domain (the `Host` header) |
| POST | `/api/v1/public/status/{slug}/unlock` | Unlock a password-protected page |
| POST | `/api/v1/public/status/{slug}/subscribe` | Subscribe by email or webhook |
| GET | `/status/{slug}/summary.json`, `/status/{slug}/rss.xml`, `/status/{slug}/badge.svg` | Feeds and badge of a public page |
| GET, PATCH | `/api/v1/admin/...` | Server admin: stats, users, roles, bans, organizations |
| GET | `/health`, `/metrics` | Health check; Prometheus metrics (private networks or `METRICS_TOKEN`) |

## Monitor history

`GET /api/v1/monitors/history?window=24h|90d` (any member; `24h` by default)

Every monitor of the organization, each with one entry per slot, oldest first: 24 hourly slots
or 90 daily slots, in whole UTC hours or days, the last slot holding now. A slot is `null` when no
check ran in it.

```json
{
  "window": "24h",
  "bucket_secs": 3600,
  "start": "2026-12-03T06:00:00Z",
  "monitors": [
    {
      "monitor_id": "4c1be06a-…",
      "slots": [{ "total": 180, "up": 178, "degraded": 0, "down": 2, "maintenance": 0, "avg_ms": 142.7 }, null]
    }
  ]
}
```

## Monitors of a notification channel

`GET /api/v1/channels/{id}/monitors` (any member)

Alerts follow one rule: a monitor with channels of its own alerts only those (a disabled one stays
silent), and a monitor with none alerts every enabled channel. The answer lists both kinds for one
channel:

- **`attached`:** monitors that list this channel. While the channel is disabled they are muted
  on it.
- **`fallback`:** monitors with no channel of their own. They alert this channel while it is
  enabled, so the list is empty for a disabled channel.

```json
{
  "channel_id": "…",
  "enabled": true,
  "attached": [{ "id": "…", "name": "Website", "monitor_type": "http", "status": "up", "paused": false }],
  "fallback": [{ "id": "…", "name": "Nightly backup", "monitor_type": "heartbeat", "status": "up", "paused": false }]
}
```

## Maintenance windows

A window puts its monitors into `maintenance` from `starts_at` to `ends_at`: checks keep running,
no incidents or alerts are raised, and status pages announce it.

- **Scope:** a window lists its monitors in `monitor_ids`. If none are listed, a page's window
  covers the monitors on its page, and an organization window covers every monitor of the
  organization.
- **Status page:** `status_page_id` names the page that shows a page window. Organization windows
  show on every page that has one of their monitors, or on every page when they list none.

### Fields

| Field | Type | Notes |
|---|---|---|
| `title` | string | Required, not blank |
| `description` | string or null | Shown to visitors and in notices. On `PATCH` an empty string clears it |
| `starts_at`, `ends_at` | RFC 3339 time | `ends_at` must be after `starts_at` and in the future |
| `monitor_ids` | array of ids | Monitors of your organization |
| `status_page_id` | id or null | Create only (`POST /api/v1/maintenance`). It cannot change later |
| `notify_subscribers` | boolean | Tell the page's subscribers about the window, see below |

`GET /api/v1/maintenance` returns the last 100 windows with all of these fields plus `id` and
`created_at`.

### Subscriber notices

`notify_subscribers` is stored with the window and controls every notice to status page
subscribers:

- **`maintenance.scheduled`:** when the window is created to start later, and when the times of a
  window that has not started change ("rescheduled").
- **`maintenance.started`:** when the window starts.
- **`maintenance.completed`:** when it ends.

Each is sent once. If `notify_subscribers` is omitted on create, the window sends the start and end
notices but no "scheduled" notice; this is how windows behaved before the setting was stored.

### Schedule

`POST /api/v1/maintenance` (admin) or `POST /api/v1/status-pages/{id}/maintenance` (admin of the
page's organization). The window is validated and saved, and its monitors enter maintenance at once
if it has already started.

### Edit

`PATCH /api/v1/maintenance/{id}` (admin of the window's organization). Send only the fields to
change; the result is checked like a new window.

- **Ended windows:** a window that has ended cannot change. The request answers `400`.
- **Ending a running window early:** send an `ends_at` in the past to end it now. Its monitors
  leave maintenance and subscribers get the "completed" notice.
- **Moving a running window to later:** its monitors leave maintenance at once, and it starts
  again, with a fresh "started" notice, at the new time.
- **Changing monitors or times of a running window:** monitors move in and out of maintenance at
  once.

### Delete

`DELETE /api/v1/maintenance/{id}` (admin) removes the window and restores its monitors' real state.

## Public status payloads

Components on `GET /api/v1/public/status/{slug}`, `/status/{slug}/summary.json` and the preview
have a `status` of `up`, `degraded`, `down`, `maintenance`, `paused` or `pending`. A paused monitor
reads `paused` and never counts towards the page's overall state.

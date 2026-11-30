import {
  Bell,
  BellOff,
  Check,
  Copy,
  MoreHorizontal,
  Send,
  Trash2,
  Webhook,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { ArrowGlyph } from "../components/BrandMark";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { PageHeader } from "../components/PageHeader";
import {
  type AlertManagerIntegrationItem,
  type ChannelItem,
  type CreateAlertManagerResponse,
  type MonitorItem,
  api,
} from "../lib/api";

const PROVIDERS: Array<{ value: string; label: string }> = [
  { value: "discord", label: "Discord webhook" },
  { value: "slack", label: "Slack webhook" },
  { value: "google_chat", label: "Google Chat webhook" },
  { value: "apprise", label: "Apprise gateway (90+ services)" },
  { value: "webhook", label: "Generic webhook (HMAC-SHA256)" },
  { value: "telegram", label: "Telegram bot" },
  { value: "ntfy", label: "ntfy" },
  { value: "smtp", label: "SMTP email" },
];

const PROVIDER_NAME: Record<string, string> = {
  discord: "Discord",
  slack: "Slack",
  google_chat: "Google Chat",
  apprise: "Apprise",
  webhook: "Webhook",
  telegram: "Telegram",
  ntfy: "ntfy",
  smtp: "Email (SMTP)",
};

/** Host plus a masked path, so a channel row never prints a webhook secret in full. */
function maskUrl(raw: string) {
  try {
    const u = new URL(raw);
    return u.pathname.length > 1 || u.search ? `${u.host}/••••••` : u.host;
  } catch {
    return raw.length > 12 ? `${raw.slice(0, 8)}••••••` : "••••••";
  }
}

/** What a channel delivers to: shown text (masked when it is a secret URL) and the full copy value. */
function channelTarget(ch: ChannelItem): { shown: string; copy?: string } | null {
  const c = ch.config as Record<string, string | undefined>;
  const url = c.webhook_url ?? c.url ?? c.server_url ?? c.apprise_url;
  if (url) return { shown: maskUrl(url), copy: url };
  if (ch.channel_type === "telegram" && c.chat_id) return { shown: `Chat ${c.chat_id}` };
  if (ch.channel_type === "ntfy" && c.topic) {
    const server = c.server_url ? maskUrl(c.server_url) : "ntfy.sh";
    return { shown: `${server}/${c.topic}` };
  }
  if (ch.channel_type === "smtp" && c.to) return { shown: `To ${c.to}` };
  return null;
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setState("copied");
        } catch {
          setState("failed");
        }
        setTimeout(() => setState("idle"), 1800);
      }}
      aria-label={state === "copied" ? `${label} copied` : state === "failed" ? `Copy failed, ${label}` : label}
      title={state === "failed" ? "Copy failed. Select the text and copy it by hand." : label}
      className="pg-icon-btn shrink-0"
    >
      {state === "copied" ? (
        <Check className="h-4 w-4" style={{ color: "var(--p-accent)" }} />
      ) : (
        <Copy className="h-4 w-4" />
      )}
    </button>
  );
}

function SecretField({ id, label, value }: { id: string; label: string; value: string }) {
  return (
    <div>
      <div id={id} className="pg-label">
        {label}
      </div>
      <div
        className="flex items-center gap-1 rounded-[4px] border pl-3"
        style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-bg)" }}
      >
        <code
          aria-labelledby={id}
          className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap py-2.5 font-mono text-[13px]"
        >
          {value}
        </code>
        <CopyButton value={value} label={`Copy ${label.toLowerCase()}`} />
      </div>
    </div>
  );
}

function ErrorLine({ children }: { children: string }) {
  return (
    <p role="alert" className="text-[14px]" style={{ color: "var(--st-down)" }}>
      {children}
    </p>
  );
}

function RowsSkeleton() {
  return (
    <ul aria-busy="true" aria-label="Loading">
      {[0, 1].map((i) => (
        <li key={i} className="space-y-2 border-t px-5 py-4" style={{ borderColor: "var(--p-line)" }}>
          <div className="pg-skeleton h-4 w-48" />
          <div className="pg-skeleton h-3.5 w-64 max-w-full" />
        </li>
      ))}
    </ul>
  );
}

type PendingDelete =
  | { kind: "channel"; id: string; name: string }
  | { kind: "alertmanager"; id: string; name: string };

export function IntegrationsPage() {
  const [channels, setChannels] = useState<ChannelItem[] | null>(null);
  const [alertManagers, setAlertManagers] = useState<AlertManagerIntegrationItem[] | null>(
    null,
  );
  const [monitors, setMonitors] = useState<MonitorItem[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Outbound channel form state
  const [channelFormOpen, setChannelFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState("discord");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [botToken, setBotToken] = useState("");
  const [chatId, setChatId] = useState("");
  const [ntfyTopic, setNtfyTopic] = useState("");
  const [ntfyServer, setNtfyServer] = useState("https://ntfy.sh");
  const [ntfyToken, setNtfyToken] = useState("");
  const [appriseUrl, setAppriseUrl] = useState("");
  const [appriseTargets, setAppriseTargets] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState(587);
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const [smtpFrom, setSmtpFrom] = useState("");
  const [smtpTo, setSmtpTo] = useState("");
  const [channelError, setChannelError] = useState<string | null>(null);
  const [savingChannel, setSavingChannel] = useState(false);
  const [testState, setTestState] = useState<
    Record<string, { pending?: boolean; text?: string; ok?: boolean }>
  >({});

  // Inbound AlertManager form state
  const [amFormOpen, setAmFormOpen] = useState(false);
  const [amName, setAmName] = useState("");
  const [amAutoResolve, setAmAutoResolve] = useState(true);
  const [amTitleTemplate, setAmTitleTemplate] = useState(
    "[{{severity}}] {{alertname}} ({{service}})",
  );
  const [amDefaultMonitor, setAmDefaultMonitor] = useState("");
  const [amError, setAmError] = useState<string | null>(null);
  const [savingAm, setSavingAm] = useState(false);
  const [createdAm, setCreatedAm] = useState<CreateAlertManagerResponse | null>(null);

  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = () => {
    const fail = (err: unknown) =>
      setLoadError(err instanceof Error ? err.message : "Could not load integrations");
    api<ChannelItem[]>("/api/v1/channels")
      .then(setChannels)
      .catch((err) => {
        setChannels((prev) => prev ?? []);
        fail(err);
      });
    api<AlertManagerIntegrationItem[]>("/api/v1/integrations/alertmanager")
      .then(setAlertManagers)
      .catch((err) => {
        setAlertManagers((prev) => prev ?? []);
        fail(err);
      });
    api<MonitorItem[]>("/api/v1/monitors").then(setMonitors).catch(() => {});
  };
  useEffect(load, []);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setChannelError(null);
    let config: Record<string, unknown> = {};
    if (type === "discord" || type === "slack" || type === "google_chat") {
      config = { webhook_url: webhookUrl.trim() };
    } else if (type === "webhook") {
      config = { url: webhookUrl.trim(), secret: secret.trim() || undefined };
    } else if (type === "telegram") {
      config = { bot_token: botToken.trim(), chat_id: chatId.trim() };
    } else if (type === "ntfy") {
      config = {
        server_url: ntfyServer.trim() || undefined,
        topic: ntfyTopic.trim(),
        token: ntfyToken.trim() || undefined,
      };
    } else if (type === "apprise") {
      config = {
        server_url: appriseUrl.trim(),
        urls: appriseTargets.trim() || undefined,
      };
    } else if (type === "smtp") {
      config = {
        host: smtpHost.trim(),
        port: Number(smtpPort),
        username: smtpUser.trim() || undefined,
        password: smtpPassword || undefined,
        from: smtpFrom.trim(),
        to: smtpTo.trim(),
      };
    }

    setSavingChannel(true);
    try {
      await api("/api/v1/channels", {
        method: "POST",
        body: JSON.stringify({ name, channel_type: type, config }),
      });
      setName("");
      setWebhookUrl("");
      setSecret("");
      setBotToken("");
      setChatId("");
      setNtfyTopic("");
      setNtfyToken("");
      setAppriseUrl("");
      setAppriseTargets("");
      setSmtpUser("");
      setSmtpPassword("");
      setChannelFormOpen(false);
      load();
    } catch (err) {
      setChannelError(err instanceof Error ? err.message : "Could not save the channel");
    } finally {
      setSavingChannel(false);
    }
  };

  const handleCreateAlertManager = async (e: FormEvent) => {
    e.preventDefault();
    setAmError(null);
    setSavingAm(true);
    try {
      const res = await api<CreateAlertManagerResponse>("/api/v1/integrations/alertmanager", {
        method: "POST",
        body: JSON.stringify({
          name: amName.trim(),
          auto_resolve: amAutoResolve,
          title_template: amTitleTemplate.trim() || null,
          default_monitor_id: amDefaultMonitor || null,
        }),
      });
      setCreatedAm(res);
      setAmName("");
      setAmFormOpen(false);
      load();
    } catch (err) {
      setAmError(
        err instanceof Error ? err.message : "Failed to create AlertManager integration",
      );
    } finally {
      setSavingAm(false);
    }
  };

  const handleTest = async (id: string) => {
    setTestState((s) => ({ ...s, [id]: { pending: true } }));
    try {
      await api(`/api/v1/channels/${id}/test`, { method: "POST" });
      setTestState((s) => ({ ...s, [id]: { text: "Test alert sent.", ok: true } }));
    } catch (err) {
      setTestState((s) => ({
        ...s,
        [id]: {
          text: err instanceof Error ? err.message : "Test delivery failed",
          ok: false,
        },
      }));
    }
  };

  const toggleChannel = async (ch: ChannelItem) => {
    try {
      await api(`/api/v1/channels/${ch.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !ch.enabled }),
      });
      setTestState((s) => ({
        ...s,
        [ch.id]: { text: ch.enabled ? "Channel disabled." : "Channel enabled.", ok: true },
      }));
      load();
    } catch (err) {
      setTestState((s) => ({
        ...s,
        [ch.id]: {
          text: err instanceof Error ? err.message : "Could not update the channel",
          ok: false,
        },
      }));
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      if (pendingDelete.kind === "channel") {
        await api(`/api/v1/channels/${pendingDelete.id}`, { method: "DELETE" });
      } else {
        await api(`/api/v1/integrations/alertmanager/${pendingDelete.id}`, {
          method: "DELETE",
        });
        if (createdAm?.integration.id === pendingDelete.id) setCreatedAm(null);
      }
      setPendingDelete(null);
      load();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Could not delete");
    } finally {
      setDeleting(false);
    }
  };

  const askDelete = (d: PendingDelete) => {
    setDeleteError(null);
    setPendingDelete(d);
  };

  return (
    <div className="pg-enter space-y-6">
      <PageHeader
        title="Integrations"
        description="Send alerts to Discord, Slack, Google Chat, Apprise, Telegram, signed webhooks, ntfy or email, and open incidents from Prometheus AlertManager."
        actions={
          <button
            type="button"
            aria-expanded={channelFormOpen}
            aria-controls="channel-form"
            onClick={() => {
              setChannelError(null);
              setChannelFormOpen((o) => !o);
            }}
            className="pg-btn pg-btn--primary"
          >
            <span>Add channel</span>
            <ArrowGlyph />
          </button>
        }
      />

      {loadError && <ErrorLine>{loadError}</ErrorLine>}

      {/* Outbound notification channels */}
      <section aria-labelledby="channels-title" className="pg-panel overflow-hidden">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-5 py-4">
          <div>
            <h2 id="channels-title" className="pg-section-title">
              Notification channels
            </h2>
            <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
              Where Uptime sends alerts when a monitor changes state.
            </p>
          </div>
          {channels && channels.length > 0 && (
            <span className="font-mono text-[13px] tabular-nums" style={{ color: "var(--p-muted)" }}>
              {channels.length}
            </span>
          )}
        </div>

        {channelFormOpen && (
          <form
            id="channel-form"
            onSubmit={handleCreate}
            aria-label="Add channel"
            className="space-y-4 border-t px-5 py-5"
            style={{
              borderColor: "var(--p-line)",
              backgroundColor: "color-mix(in srgb, var(--p-bg) 45%, var(--p-surface))",
            }}
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label htmlFor="ch-name" className="pg-label">
                  Channel name
                </label>
                <input
                  id="ch-name"
                  type="text"
                  required
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="#ops-alerts"
                  className="pg-input"
                />
              </div>

              <div>
                <label htmlFor="ch-type" className="pg-label">
                  Provider
                </label>
                <select
                  id="ch-type"
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                  className="pg-select"
                >
                  {PROVIDERS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>

              {(type === "discord" ||
                type === "slack" ||
                type === "google_chat" ||
                type === "webhook") && (
                <div className={type === "webhook" ? "" : "md:col-span-2"}>
                  <label htmlFor="ch-webhook" className="pg-label">
                    Webhook URL
                  </label>
                  <input
                    id="ch-webhook"
                    type="url"
                    required
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder={
                      type === "google_chat"
                        ? "https://chat.googleapis.com/v1/spaces/..."
                        : "https://hooks.example.com/..."
                    }
                    className="pg-input font-mono"
                  />
                </div>
              )}

              {type === "webhook" && (
                <div>
                  <label htmlFor="ch-secret" className="pg-label">
                    HMAC signing secret (optional)
                  </label>
                  <input
                    id="ch-secret"
                    type="password"
                    autoComplete="off"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder="whsec_..."
                    className="pg-input font-mono"
                  />
                </div>
              )}

              {type === "apprise" && (
                <>
                  <div className="md:col-span-2">
                    <label htmlFor="ch-apprise-url" className="pg-label">
                      Apprise API endpoint URL
                    </label>
                    <input
                      id="ch-apprise-url"
                      type="url"
                      required
                      value={appriseUrl}
                      onChange={(e) => setAppriseUrl(e.target.value)}
                      placeholder="https://apprise.internal/notify/ops"
                      className="pg-input font-mono"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label htmlFor="ch-apprise-targets" className="pg-label">
                      Target URLs (optional with a stateful Apprise key)
                    </label>
                    <input
                      id="ch-apprise-targets"
                      type="text"
                      value={appriseTargets}
                      onChange={(e) => setAppriseTargets(e.target.value)}
                      placeholder="pover://user@token, gotify://host/token"
                      className="pg-input font-mono"
                    />
                  </div>
                </>
              )}

              {type === "telegram" && (
                <>
                  <div>
                    <label htmlFor="ch-tg-token" className="pg-label">
                      Bot token
                    </label>
                    <input
                      id="ch-tg-token"
                      type="password"
                      autoComplete="off"
                      required
                      value={botToken}
                      onChange={(e) => setBotToken(e.target.value)}
                      placeholder="123456:ABC-DEF..."
                      className="pg-input font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="ch-tg-chat" className="pg-label">
                      Chat ID
                    </label>
                    <input
                      id="ch-tg-chat"
                      type="text"
                      required
                      value={chatId}
                      onChange={(e) => setChatId(e.target.value)}
                      placeholder="-1001234567890"
                      className="pg-input font-mono"
                    />
                  </div>
                </>
              )}

              {type === "ntfy" && (
                <>
                  <div>
                    <label htmlFor="ch-ntfy-server" className="pg-label">
                      Server URL
                    </label>
                    <input
                      id="ch-ntfy-server"
                      type="url"
                      value={ntfyServer}
                      onChange={(e) => setNtfyServer(e.target.value)}
                      placeholder="https://ntfy.sh"
                      className="pg-input font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="ch-ntfy-topic" className="pg-label">
                      Topic name
                    </label>
                    <input
                      id="ch-ntfy-topic"
                      type="text"
                      required
                      value={ntfyTopic}
                      onChange={(e) => setNtfyTopic(e.target.value)}
                      placeholder="uptime-ops"
                      className="pg-input font-mono"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label htmlFor="ch-ntfy-token" className="pg-label">
                      Access token (optional)
                    </label>
                    <input
                      id="ch-ntfy-token"
                      type="password"
                      autoComplete="off"
                      value={ntfyToken}
                      onChange={(e) => setNtfyToken(e.target.value)}
                      placeholder="tk_..."
                      className="pg-input font-mono"
                    />
                  </div>
                </>
              )}

              {type === "smtp" && (
                <>
                  <div>
                    <label htmlFor="ch-smtp-host" className="pg-label">
                      SMTP host
                    </label>
                    <input
                      id="ch-smtp-host"
                      type="text"
                      required
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                      placeholder="smtp.mailgun.org"
                      className="pg-input font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="ch-smtp-port" className="pg-label">
                      Port
                    </label>
                    <input
                      id="ch-smtp-port"
                      type="number"
                      required
                      min={1}
                      max={65535}
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(Number(e.target.value))}
                      aria-describedby="ch-smtp-hint"
                      className="pg-input font-mono"
                    />
                    <p id="ch-smtp-hint" className="mt-1.5 text-[13px]" style={{ color: "var(--p-muted)" }}>
                      465 uses implicit TLS. Other ports upgrade with STARTTLS.
                    </p>
                  </div>
                  <div>
                    <label htmlFor="ch-smtp-user" className="pg-label">
                      Username (optional)
                    </label>
                    <input
                      id="ch-smtp-user"
                      type="text"
                      autoComplete="off"
                      value={smtpUser}
                      onChange={(e) => setSmtpUser(e.target.value)}
                      className="pg-input font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="ch-smtp-password" className="pg-label">
                      Password (optional)
                    </label>
                    <input
                      id="ch-smtp-password"
                      type="password"
                      autoComplete="new-password"
                      value={smtpPassword}
                      onChange={(e) => setSmtpPassword(e.target.value)}
                      className="pg-input font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="ch-smtp-from" className="pg-label">
                      From address
                    </label>
                    <input
                      id="ch-smtp-from"
                      type="email"
                      required
                      value={smtpFrom}
                      onChange={(e) => setSmtpFrom(e.target.value)}
                      placeholder="alerts@company.example"
                      className="pg-input"
                    />
                  </div>
                  <div>
                    <label htmlFor="ch-smtp-to" className="pg-label">
                      Recipient address
                    </label>
                    <input
                      id="ch-smtp-to"
                      type="email"
                      required
                      value={smtpTo}
                      onChange={(e) => setSmtpTo(e.target.value)}
                      placeholder="oncall@company.example"
                      className="pg-input"
                    />
                  </div>
                </>
              )}
            </div>

            {channelError && <ErrorLine>{channelError}</ErrorLine>}

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setChannelFormOpen(false)}
                className="pg-btn pg-btn--secondary"
              >
                Cancel
              </button>
              <button type="submit" disabled={savingChannel} className="pg-btn pg-btn--primary">
                {savingChannel ? "Saving..." : "Save channel"}
              </button>
            </div>
          </form>
        )}

        {channels === null ? (
          <RowsSkeleton />
        ) : channels.length === 0 ? (
          !channelFormOpen && (
            <div className="border-t p-4" style={{ borderColor: "var(--p-line)" }}>
              <EmptyState icon={Bell} title="No notification channels">
                Add a channel so Uptime can tell your team when a monitor goes down or
                recovers. Use Add channel above.
              </EmptyState>
            </div>
          )
        ) : (
          <ul className="divide-y border-t" style={{ borderColor: "var(--p-line)" }}>
            {channels.map((ch) => {
              const target = channelTarget(ch);
              const test = testState[ch.id];
              return (
                <li key={ch.id} className="px-5 py-4" style={{ borderColor: "var(--p-line)" }}>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <span
                        aria-hidden="true"
                        className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border"
                        style={{ borderColor: "var(--p-line)", color: "var(--p-accent)" }}
                      >
                        <Bell className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[15px] font-medium">{ch.name}</span>
                          <span className="pg-chip">{PROVIDER_NAME[ch.channel_type] ?? ch.channel_type}</span>
                          {!ch.enabled && (
                            <span className="pg-chip" style={{ color: "var(--st-warn)" }}>
                              Disabled
                            </span>
                          )}
                        </div>
                        {target && (
                          <div className="mt-0.5 flex min-w-0 items-center gap-1">
                            <span
                              className="truncate font-mono text-[13px]"
                              style={{ color: "var(--p-muted)" }}
                            >
                              {target.shown}
                            </span>
                            {target.copy && (
                              <CopyButton value={target.copy} label={`Copy URL for ${ch.name}`} />
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleTest(ch.id)}
                        disabled={test?.pending}
                        className="pg-btn pg-btn--secondary pg-btn--compact"
                      >
                        <Send className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{test?.pending ? "Sending..." : "Send test"}</span>
                      </button>
                      <Menu
                        label={`Actions for ${ch.name}`}
                        triggerLabel={`More actions for ${ch.name}`}
                        triggerClassName="pg-icon-btn"
                        align="end"
                        items={[
                          {
                            label: ch.enabled ? "Disable channel" : "Enable channel",
                            icon: ch.enabled ? BellOff : Bell,
                            onSelect: () => toggleChannel(ch),
                          },
                          {
                            label: "Delete channel",
                            icon: Trash2,
                            danger: true,
                            onSelect: () =>
                              askDelete({ kind: "channel", id: ch.id, name: ch.name }),
                          },
                        ]}
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </Menu>
                    </div>
                  </div>
                  {test?.text && (
                    <p
                      role={test.ok ? "status" : "alert"}
                      className="mt-2 text-[13px] sm:pl-11"
                      style={{ color: test.ok ? "var(--st-up)" : "var(--st-down)" }}
                    >
                      {test.text}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Inbound Prometheus AlertManager receivers */}
      <section aria-labelledby="am-title" className="pg-panel overflow-hidden">
        <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h2 id="am-title" className="pg-section-title">
              AlertManager receivers
            </h2>
            <p className="mt-1 max-w-[70ch] text-[14px] leading-relaxed" style={{ color: "var(--p-muted)" }}>
              Accept Prometheus AlertManager v4 webhooks, deduplicate by fingerprint, fill{" "}
              <code className="font-mono text-[13px]">{"{{label}}"}</code> templates and resolve
              incidents when alerts clear.
            </p>
          </div>
          <button
            type="button"
            aria-expanded={amFormOpen}
            aria-controls="am-form"
            onClick={() => {
              setAmError(null);
              setAmFormOpen((o) => !o);
            }}
            className="pg-btn pg-btn--secondary shrink-0"
          >
            <Webhook className="h-4 w-4" aria-hidden="true" />
            <span>Add receiver</span>
          </button>
        </div>

        {amFormOpen && (
          <form
            id="am-form"
            onSubmit={handleCreateAlertManager}
            aria-label="Add AlertManager receiver"
            className="space-y-4 border-t px-5 py-5"
            style={{
              borderColor: "var(--p-line)",
              backgroundColor: "color-mix(in srgb, var(--p-bg) 45%, var(--p-surface))",
            }}
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <label htmlFor="am-name" className="pg-label">
                  Receiver name
                </label>
                <input
                  id="am-name"
                  type="text"
                  required
                  autoFocus
                  value={amName}
                  onChange={(e) => setAmName(e.target.value)}
                  placeholder="k8s-prod-alertmanager"
                  className="pg-input"
                />
              </div>
              <div>
                <label htmlFor="am-template" className="pg-label">
                  Incident title template (optional)
                </label>
                <input
                  id="am-template"
                  type="text"
                  value={amTitleTemplate}
                  onChange={(e) => setAmTitleTemplate(e.target.value)}
                  placeholder="[{{severity}}] {{alertname}} ({{instance}})"
                  className="pg-input font-mono text-[13px]"
                />
              </div>
              <div>
                <label htmlFor="am-monitor" className="pg-label">
                  Link incidents to monitor (optional)
                </label>
                <select
                  id="am-monitor"
                  value={amDefaultMonitor}
                  onChange={(e) => setAmDefaultMonitor(e.target.value)}
                  className="pg-select"
                >
                  <option value="">Organization-level incidents</option>
                  {monitors.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <label className="flex min-h-[44px] cursor-pointer items-start gap-2.5 text-[14px]">
              <input
                type="checkbox"
                checked={amAutoResolve}
                onChange={(e) => setAmAutoResolve(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--p-action)]"
              />
              <span>
                Resolve matching open incidents when AlertManager sends{" "}
                <code className="font-mono text-[13px]">status: resolved</code>
              </span>
            </label>

            {amError && <ErrorLine>{amError}</ErrorLine>}

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setAmFormOpen(false)}
                className="pg-btn pg-btn--secondary"
              >
                Cancel
              </button>
              <button type="submit" disabled={savingAm} className="pg-btn pg-btn--primary">
                {savingAm ? "Creating..." : "Create receiver"}
              </button>
            </div>
          </form>
        )}

        {createdAm && (
          <div
            className="space-y-4 border-t px-5 py-5"
            style={{ borderColor: "var(--st-up-line)", backgroundColor: "var(--st-up-bg)" }}
          >
            <div>
              <h3 className="text-[15px] font-medium" style={{ color: "var(--st-up)" }}>
                Receiver {createdAm.integration.name} created
              </h3>
              <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
                Copy the bearer token now. Uptime shows it once; point AlertManager's webhook
                config at the URL and send the token in the Authorization header.
              </p>
            </div>
            <SecretField id="am-created-url" label="Webhook URL" value={createdAm.webhook_url} />
            <SecretField id="am-created-token" label="Bearer token" value={createdAm.raw_token} />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setCreatedAm(null)}
                className="pg-btn pg-btn--secondary"
              >
                I saved the token
              </button>
            </div>
          </div>
        )}

        {alertManagers === null ? (
          <RowsSkeleton />
        ) : alertManagers.length === 0 ? (
          !amFormOpen &&
          !createdAm && (
            <div className="border-t p-4" style={{ borderColor: "var(--p-line)" }}>
              <EmptyState icon={Webhook} title="No AlertManager receivers">
                Add a receiver to turn firing Prometheus alerts into Uptime incidents.
              </EmptyState>
            </div>
          )
        ) : (
          <ul className="divide-y border-t" style={{ borderColor: "var(--p-line)" }}>
            {alertManagers.map((am) => (
              <li
                key={am.id}
                className="flex items-start gap-3 px-5 py-4"
                style={{ borderColor: "var(--p-line)" }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-medium">{am.name}</span>
                    <span className="pg-chip" title="Token prefix">
                      {am.token_prefix}...
                    </span>
                    {am.auto_resolve && <span className="pg-chip">Auto-resolve</span>}
                    {!am.enabled && (
                      <span className="pg-chip" style={{ color: "var(--st-warn)" }}>
                        Disabled
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex min-w-0 items-center gap-1">
                    <span
                      className="truncate font-mono text-[13px]"
                      style={{ color: "var(--p-muted)" }}
                    >
                      POST {maskUrl(am.webhook_url)}
                    </span>
                    <CopyButton value={am.webhook_url} label={`Copy webhook URL for ${am.name}`} />
                  </div>
                </div>
                <Menu
                  label={`Actions for ${am.name}`}
                  triggerLabel={`More actions for ${am.name}`}
                  triggerClassName="pg-icon-btn"
                  align="end"
                  items={[
                    {
                      label: "Delete receiver",
                      icon: Trash2,
                      danger: true,
                      onSelect: () =>
                        askDelete({ kind: "alertmanager", id: am.id, name: am.name }),
                    },
                  ]}
                >
                  <MoreHorizontal className="h-4 w-4" />
                </Menu>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Dialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title={pendingDelete?.kind === "alertmanager" ? "Delete receiver" : "Delete channel"}
        description={
          pendingDelete
            ? pendingDelete.kind === "alertmanager"
              ? `AlertManager webhooks sent to ${pendingDelete.name} stop opening incidents and its token stops working.`
              : `Uptime stops sending alerts to ${pendingDelete.name}. Monitors that use it lose this route.`
            : undefined
        }
      >
        {deleteError && (
          <div className="mb-3">
            <ErrorLine>{deleteError}</ErrorLine>
          </div>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={() => setPendingDelete(null)}
            className="pg-btn pg-btn--secondary"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={confirmDelete}
            disabled={deleting}
            className="pg-btn pg-btn--danger"
          >
            {deleting
              ? "Deleting..."
              : pendingDelete?.kind === "alertmanager"
                ? "Delete receiver"
                : "Delete channel"}
          </button>
        </div>
      </Dialog>
    </div>
  );
}

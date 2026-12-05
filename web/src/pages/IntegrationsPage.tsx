import {
  Bell,
  BellOff,
  type LucideIcon,
  Mail,
  Megaphone,
  MoreHorizontal,
  Pencil,
  RotateCw,
  Send,
  Trash2,
  Webhook,
} from "lucide-react";
import { type FormEvent, Fragment, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { CopyButton } from "../components/CopyButton";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { PageHeader } from "../components/PageHeader";
import { StatusGlyph, uiState } from "../components/StatusBadge";
import {
  type AlertManagerIntegrationItem,
  type ChannelItem,
  type ChannelUsage,
  type CreateAlertManagerResponse,
  api,
} from "../lib/api";
import { useMonitorData } from "../lib/monitor-data";
import "../styles/ops.css";

/** Channel kinds, in picker order. A brand shows its own logo; the rest a neutral glyph. */
const KINDS: Array<{ value: string; name: string; desc: string; logo?: string; glyph?: LucideIcon }> = [
  { value: "slack", name: "Slack", desc: "Incoming webhook", logo: "/icons/slack.svg" },
  { value: "discord", name: "Discord", desc: "Channel webhook", logo: "/icons/discord.svg" },
  { value: "telegram", name: "Telegram", desc: "Bot message", logo: "/icons/telegram.svg" },
  { value: "google_chat", name: "Google Chat", desc: "Space webhook", logo: "/icons/google-chat.svg" },
  { value: "ntfy", name: "ntfy", desc: "Push to a topic", logo: "/icons/ntfy.svg" },
  { value: "smtp", name: "Email", desc: "Your SMTP server", glyph: Mail },
  { value: "webhook", name: "Webhook", desc: "Signed with HMAC-SHA256", glyph: Webhook },
  { value: "apprise", name: "Apprise", desc: "Gateway to 90+ services", glyph: Megaphone },
];

const KIND = new Map(KINDS.map((k) => [k.value, k]));

function KindIcon({ kind, large }: { kind: string; large?: boolean }) {
  const k = KIND.get(kind);
  const Glyph = k?.glyph ?? Bell;
  return (
    <span className={`ops-brand ${large ? "ops-brand--lg" : ""}`} aria-hidden="true">
      {k?.logo ? <img src={k.logo} alt="" width={20} height={20} /> : <Glyph />}
    </span>
  );
}

function PrometheusIcon({ className }: { className?: string }) {
  return <img src="/icons/prometheus.svg" alt="" width={20} height={20} className={className} />;
}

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

function SecretField({ id, label, value }: { id: string; label: string; value: string }) {
  return (
    <div>
      <div id={id} className="pg-label">
        {label}
      </div>
      <div
        className="flex items-center gap-1 rounded-[var(--r-md)] border pl-3"
        style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-surface)" }}
      >
        <code
          aria-labelledby={id}
          className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap py-2.5 font-mono text-[12.5px]"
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
    <p role="alert" className="text-[13.5px]" style={{ color: "var(--st-down)" }}>
      {children}
    </p>
  );
}

/** Enabled or disabled, as a glyph and a word. */
function OnOff({ on }: { on: boolean }) {
  const state = on ? "up" : "paused";
  return (
    <span className="pg-state" data-state={state}>
      <StatusGlyph state={state} />
      {on ? "Enabled" : "Disabled"}
    </span>
  );
}

/** One line on which monitors alert through a channel; null while it loads. */
function usageSummary(usage: ChannelUsage | undefined): string | null {
  if (!usage) return null;
  const n = usage.attached.length;
  const parts: string[] = [];
  if (n > 0) parts.push(`${n} monitor${n === 1 ? "" : "s"}${usage.enabled ? "" : ", muted"}`);
  if (usage.fallback.length > 0) parts.push(`${n > 0 ? "+ " : ""}${usage.fallback.length} without channels`);
  return parts.length ? parts.join(" ") : "No monitors";
}

/** The monitors behind a channel's summary, as links. */
function UsageList({ usage }: { usage: ChannelUsage }) {
  const group = (title: string, hint: string, list: ChannelUsage["attached"]) =>
    list.length > 0 && (
      <div className="min-w-0">
        <div className="text-[12.5px] font-medium">{title}</div>
        <p className="pg-hint" style={{ marginTop: 2 }}>
          {hint}
        </p>
        <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
          {list.map((m) => {
            const state = uiState(m.status, m.paused);
            return (
              <li key={m.id}>
                <Link to={`/monitors/${m.id}`} className="pg-link inline-flex items-center gap-1.5 text-[13px] font-normal">
                  <StatusGlyph state={state} size={8} />
                  {m.name}
                  <span className="sr-only">, {state}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    );
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {group(
        "Attached monitors",
        usage.enabled
          ? "These monitors alert this channel and their other attached channels."
          : "These monitors are muted here while the channel is disabled.",
        usage.attached,
      )}
      {group(
        "Monitors without channels",
        "They have no channel of their own, so they alert every enabled channel, this one included.",
        usage.fallback,
      )}
      {usage.attached.length === 0 && usage.fallback.length === 0 && (
        <p className="pg-hint" style={{ marginTop: 0 }}>
          No monitor alerts through this channel. Attach it to a monitor in the monitor's alert settings.
        </p>
      )}
    </div>
  );
}

function RowsSkeleton() {
  return (
    <ul aria-busy="true" aria-label="Loading">
      {[0, 1, 2].map((i) => (
        <li
          key={i}
          className="flex items-center gap-3 border-b px-4 py-3 last:border-b-0"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div className="pg-skeleton h-7 w-7" />
          <div className="pg-skeleton h-4 w-36" />
          <div className="pg-skeleton hidden h-4 w-48 md:block" />
          <div className="pg-skeleton ml-auto h-7 w-24" />
        </li>
      ))}
    </ul>
  );
}

type PendingDelete =
  | { kind: "channel"; id: string; name: string }
  | { kind: "alertmanager"; id: string; name: string };

type TestState = Record<string, { pending?: boolean; text?: string; ok?: boolean }>;

export function IntegrationsPage() {
  const { monitors: monitorList } = useMonitorData();
  const monitors = monitorList ?? [];
  const [channels, setChannels] = useState<ChannelItem[] | null>(null);
  const [alertManagers, setAlertManagers] = useState<AlertManagerIntegrationItem[] | null>(
    null,
  );
  const [loadError, setLoadError] = useState<string | null>(null);

  // Outbound channel form state
  const [channelFormOpen, setChannelFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState("slack");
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
  const [testState, setTestState] = useState<TestState>({});
  const [usage, setUsage] = useState<Record<string, ChannelUsage>>({});
  const [usageOpen, setUsageOpen] = useState<string | null>(null);

  // Rename
  const [renaming, setRenaming] = useState<ChannelItem | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [savingRename, setSavingRename] = useState(false);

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
    setLoadError(null);
    api<ChannelItem[]>("/api/v1/channels")
      .then((list) => {
        setChannels(list);
        // Which monitors alert through each channel; a failed lookup just leaves the cell empty.
        Promise.allSettled(
          list.map((ch) => api<ChannelUsage>(`/api/v1/channels/${ch.id}/monitors`)),
        ).then((results) => {
          const next: Record<string, ChannelUsage> = {};
          for (const r of results) if (r.status === "fulfilled") next[r.value.channel_id] = r.value;
          setUsage(next);
        });
      })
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
  };
  useEffect(load, []);

  const monitorNames = useMemo(
    () => new Map(monitors.map((m) => [m.id, m.name])),
    [monitors],
  );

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

  const handleRename = async (e: FormEvent) => {
    e.preventDefault();
    if (!renaming) return;
    setRenameError(null);
    setSavingRename(true);
    try {
      await api(`/api/v1/channels/${renaming.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: renameValue.trim() }),
      });
      setRenaming(null);
      load();
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : "Could not rename the channel");
    } finally {
      setSavingRename(false);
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

  const toggleChannelForm = () => {
    setChannelError(null);
    setChannelFormOpen((o) => !o);
  };

  const toggleAmForm = () => {
    setAmError(null);
    setAmFormOpen((o) => !o);
  };

  const channelMenu = (ch: ChannelItem) => (
    <Menu
      label={`Actions for ${ch.name}`}
      triggerLabel={`More actions for ${ch.name}`}
      triggerClassName="pg-icon-btn"
      align="end"
      items={[
        {
          label: "Rename channel",
          icon: Pencil,
          onSelect: () => {
            setRenameError(null);
            setRenameValue(ch.name);
            setRenaming(ch);
          },
        },
        {
          label: ch.enabled ? "Disable channel" : "Enable channel",
          icon: ch.enabled ? BellOff : Bell,
          onSelect: () => toggleChannel(ch),
        },
        { separator: true },
        {
          label: "Delete channel",
          icon: Trash2,
          danger: true,
          onSelect: () => askDelete({ kind: "channel", id: ch.id, name: ch.name }),
        },
      ]}
    >
      <MoreHorizontal className="h-4 w-4" />
    </Menu>
  );

  const usageButton = (ch: ChannelItem, panelId: string) => {
    const text = usageSummary(usage[ch.id]);
    if (text === null) return <span className="pg-skeleton inline-block h-3 w-20" aria-hidden="true" />;
    const open = usageOpen === ch.id;
    return (
      <button
        type="button"
        className="pg-link text-[13px] font-normal"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setUsageOpen(open ? null : ch.id)}
      >
        {text}
      </button>
    );
  };

  const usagePanel = (ch: ChannelItem, id: string) =>
    usageOpen === ch.id && usage[ch.id] ? (
      <div id={id} className="py-2">
        <UsageList usage={usage[ch.id]} />
      </div>
    ) : null;

  const testButton = (ch: ChannelItem) => {
    const test = testState[ch.id];
    return (
      <button
        type="button"
        onClick={() => handleTest(ch.id)}
        disabled={test?.pending}
        className="pg-btn pg-btn--secondary pg-btn--compact"
      >
        <Send className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{test?.pending ? "Sending..." : "Send test"}</span>
      </button>
    );
  };

  const testResult = (ch: ChannelItem) => {
    const test = testState[ch.id];
    if (!test?.text) return null;
    return (
      <p
        role={test.ok ? "status" : "alert"}
        className="pg-state text-[12.5px]"
        data-state={test.ok ? "up" : "down"}
        style={{ whiteSpace: "normal" }}
      >
        <StatusGlyph state={test.ok ? "up" : "down"} size={9} />
        <span className="[overflow-wrap:anywhere]">{test.text}</span>
      </p>
    );
  };

  const destination = (ch: ChannelItem) => {
    const target = channelTarget(ch);
    if (!target) return <span style={{ color: "var(--p-muted)" }}>Not shown</span>;
    return (
      <span className="flex min-w-0 items-center gap-1">
        <span className="pg-num truncate text-[12.5px]" style={{ color: "var(--p-muted)" }} title={target.shown}>
          {target.shown}
        </span>
        {target.copy && <CopyButton value={target.copy} label={`Copy URL for ${ch.name}`} />}
      </span>
    );
  };

  const channelsEmpty = channels !== null && channels.length === 0;
  const enabledCount = channels?.filter((c) => c.enabled).length ?? 0;
  const amEmpty = alertManagers !== null && alertManagers.length === 0;

  return (
    <div className="pg-enter space-y-5">
      <PageHeader
        title="Notifications"
        description="Where Uptime sends alerts when a monitor changes state, and the Prometheus AlertManager receivers that open incidents."
        actions={
          !(channelsEmpty && !channelFormOpen) && (
            <button
              type="button"
              aria-expanded={channelFormOpen}
              aria-controls="channel-form"
              onClick={toggleChannelForm}
              className="pg-btn pg-btn--primary"
            >
              <span>Add channel</span>
              <ArrowGlyph />
            </button>
          )
        }
      />

      {loadError && (
        <div
          className="pg-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3"
          style={{ borderColor: "var(--st-down-line)" }}
        >
          <ErrorLine>{loadError}</ErrorLine>
          <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* Outbound notification channels */}
      <section aria-labelledby="channels-title" className="pg-panel overflow-hidden">
        <div className="pg-panel__head">
          <h2 id="channels-title" className="pg-section-title">
            Channels
          </h2>
          {channels && channels.length > 0 && (
            <span className="text-[12.5px]" style={{ color: "var(--p-muted)" }}>
              <span className="pg-num">{enabledCount}</span> of{" "}
              <span className="pg-num">{channels.length}</span> enabled
            </span>
          )}
        </div>

        {channelFormOpen && (
          <form
            id="channel-form"
            onSubmit={handleCreate}
            aria-label="Add channel"
            className="ops-inset space-y-5 px-4 py-4 sm:px-5"
            style={{ borderTop: 0, borderBottom: "1px solid var(--p-line)" }}
          >
            <fieldset>
              <legend className="pg-label">Kind</legend>
              <div className="ops-kinds">
                {KINDS.map((k) => (
                  <label key={k.value} className="ops-kind">
                    <input
                      type="radio"
                      name="ch-type"
                      value={k.value}
                      checked={type === k.value}
                      onChange={() => setType(k.value)}
                    />
                    <KindIcon kind={k.value} large />
                    <span className="min-w-0">
                      <span className="ops-kind__name">{k.name}</span>
                      <span className="ops-kind__desc">{k.desc}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="md:col-span-2 md:max-w-[calc(50%-8px)]">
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
                    <p id="ch-smtp-hint" className="pg-hint">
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
            <EmptyState
              icon={Bell}
              title="No notification channels"
              action={
                <div className="space-y-4">
                  <ul className="flex flex-wrap gap-x-4 gap-y-2">
                    {KINDS.map((k) => (
                      <li key={k.value} className="flex items-center gap-2 text-[13px]">
                        <KindIcon kind={k.value} />
                        <span style={{ color: "var(--p-muted)" }}>{k.name}</span>
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    aria-expanded={channelFormOpen}
                    aria-controls="channel-form"
                    onClick={toggleChannelForm}
                    className="pg-btn pg-btn--primary"
                  >
                    <span>Add channel</span>
                    <ArrowGlyph />
                  </button>
                </div>
              }
            >
              Add a channel so Uptime can tell your team when a monitor goes down or recovers.
            </EmptyState>
          )
        ) : (
          <>
            <table className="pg-table hidden lg:table">
              <thead>
                <tr>
                  <th scope="col">Channel</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Destination</th>
                  <th scope="col">Monitors</th>
                  <th scope="col">State</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {channels.map((ch) => {
                  const result = testResult(ch);
                  return (
                    <Fragment key={ch.id}>
                      <tr>
                        <td>
                          <span className="flex min-w-0 items-center gap-2.5">
                            <KindIcon kind={ch.channel_type} />
                            <span className="truncate font-medium">{ch.name}</span>
                          </span>
                        </td>
                        <td className="whitespace-nowrap">
                          {KIND.get(ch.channel_type)?.name ?? ch.channel_type}
                        </td>
                        <td className="max-w-[260px]">{destination(ch)}</td>
                        <td className="whitespace-nowrap">{usageButton(ch, `usage-t-${ch.id}`)}</td>
                        <td>
                          <OnOff on={ch.enabled} />
                        </td>
                        <td className="w-[1%] whitespace-nowrap py-1">
                          <span className="flex items-center justify-end gap-1.5">
                            {testButton(ch)}
                            {channelMenu(ch)}
                          </span>
                        </td>
                      </tr>
                      {usageOpen === ch.id && usage[ch.id] && (
                        <tr>
                          <td colSpan={6} style={{ height: "auto" }}>
                            {usagePanel(ch, `usage-t-${ch.id}`)}
                          </td>
                        </tr>
                      )}
                      {result && (
                        <tr>
                          <td colSpan={6} className="py-2" style={{ height: "auto" }}>
                            {result}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>

            {/* Stacked records below 1024px */}
            <ul className="lg:hidden">
              {channels.map((ch) => (
                <li key={ch.id} className="ops-record">
                  <div className="flex items-center gap-3">
                    <KindIcon kind={ch.channel_type} large />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[14px] font-medium">{ch.name}</div>
                      <div className="flex flex-wrap items-center gap-x-2.5 text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                        <span>{KIND.get(ch.channel_type)?.name ?? ch.channel_type}</span>
                        <OnOff on={ch.enabled} />
                      </div>
                    </div>
                    {channelMenu(ch)}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">{destination(ch)}</div>
                    {testButton(ch)}
                  </div>
                  <div className="text-[13px]">
                    <span className="mr-2" style={{ color: "var(--p-muted)" }}>
                      Monitors
                    </span>
                    {usageButton(ch, `usage-l-${ch.id}`)}
                  </div>
                  {usagePanel(ch, `usage-l-${ch.id}`)}
                  {testResult(ch)}
                </li>
              ))}
            </ul>

            <p className="pg-hint border-t px-4 py-2.5 sm:px-5" style={{ borderColor: "var(--p-line)", marginTop: 0 }}>
              A monitor with its own channels alerts only those. A monitor with none alerts every
              enabled channel.
            </p>
          </>
        )}
      </section>

      {/* Inbound Prometheus AlertManager receivers */}
      <section aria-labelledby="am-title" className="pg-panel overflow-hidden">
        <div className="flex flex-col gap-3 border-b px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5" style={{ borderColor: "var(--p-line)" }}>
          <div className="flex min-w-0 items-start gap-3">
            <span className="ops-brand ops-brand--lg" aria-hidden="true">
              <PrometheusIcon />
            </span>
            <div className="min-w-0">
              <h2 id="am-title" className="pg-section-title">
                AlertManager receivers
              </h2>
              <p className="mt-0.5 max-w-[70ch] text-[13px] leading-relaxed" style={{ color: "var(--p-muted)" }}>
                Accept Prometheus AlertManager v4 webhooks, deduplicate by fingerprint, fill{" "}
                <code className="font-mono text-[12px]">{"{{label}}"}</code> templates and resolve
                incidents when alerts clear.
              </p>
            </div>
          </div>
          {!(amEmpty && !amFormOpen && !createdAm) && (
            <button
              type="button"
              aria-expanded={amFormOpen}
              aria-controls="am-form"
              onClick={toggleAmForm}
              className="pg-btn pg-btn--secondary shrink-0 self-start sm:self-center"
            >
              <Webhook className="h-4 w-4" aria-hidden="true" />
              <span>Add receiver</span>
            </button>
          )}
        </div>

        {amFormOpen && (
          <form
            id="am-form"
            onSubmit={handleCreateAlertManager}
            aria-label="Add AlertManager receiver"
            className="ops-inset space-y-4 px-4 py-4 sm:px-5"
            style={{ borderTop: 0, borderBottom: "1px solid var(--p-line)" }}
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

            <label className="flex min-h-[44px] cursor-pointer items-start gap-2.5 text-[13.5px]">
              <input
                type="checkbox"
                checked={amAutoResolve}
                onChange={(e) => setAmAutoResolve(e.target.checked)}
                className="pg-check mt-0.5 shrink-0"
              />
              <span>
                Resolve matching open incidents when AlertManager sends{" "}
                <code className="font-mono text-[12.5px]">status: resolved</code>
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
            className="space-y-4 border-b px-4 py-4 sm:px-5"
            style={{ borderColor: "var(--st-up-line)", backgroundColor: "var(--st-up-bg)" }}
          >
            <div>
              <h3 className="pg-state text-[14px]" data-state="up">
                <StatusGlyph state="up" />
                Receiver {createdAm.integration.name} created
              </h3>
              <p className="mt-1 text-[13.5px]" style={{ color: "var(--p-muted)" }}>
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
            <EmptyState
              icon={Webhook}
              title="No AlertManager receivers"
              action={
                <button
                  type="button"
                  aria-expanded={amFormOpen}
                  aria-controls="am-form"
                  onClick={toggleAmForm}
                  className="pg-btn pg-btn--secondary"
                >
                  <Webhook className="h-4 w-4" aria-hidden="true" />
                  <span>Add receiver</span>
                </button>
              }
            >
              Add a receiver to turn firing Prometheus alerts into Uptime incidents.
            </EmptyState>
          )
        ) : (
          <>
            <table className="pg-table hidden lg:table">
              <thead>
                <tr>
                  <th scope="col">Receiver</th>
                  <th scope="col">Webhook URL</th>
                  <th scope="col">Token</th>
                  <th scope="col">Incidents on</th>
                  <th scope="col">Auto-resolve</th>
                  <th scope="col">State</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {alertManagers.map((am) => (
                  <tr key={am.id}>
                    <td className="font-medium">{am.name}</td>
                    <td className="max-w-[260px]">
                      <span className="flex min-w-0 items-center gap-1">
                        <span className="pg-num truncate text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                          POST {maskUrl(am.webhook_url)}
                        </span>
                        <CopyButton value={am.webhook_url} label={`Copy webhook URL for ${am.name}`} />
                      </span>
                    </td>
                    <td>
                      <span className="pg-num text-[12.5px]" style={{ color: "var(--p-muted)" }} title="Token prefix">
                        {am.token_prefix}...
                      </span>
                    </td>
                    <td className="max-w-[180px] truncate">
                      {am.default_monitor_id
                        ? (monitorNames.get(am.default_monitor_id) ?? "A monitor")
                        : "Organization"}
                    </td>
                    <td>{am.auto_resolve ? "Yes" : "No"}</td>
                    <td>
                      <OnOff on={am.enabled} />
                    </td>
                    <td className="w-[1%] text-right">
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
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <ul className="lg:hidden">
              {alertManagers.map((am) => (
                <li key={am.id} className="ops-record">
                  <div className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate text-[14px] font-medium">{am.name}</span>
                    <span className="flex items-center gap-2">
                      <OnOff on={am.enabled} />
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
                    </span>
                  </div>
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="pg-num truncate text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                      POST {maskUrl(am.webhook_url)}
                    </span>
                    <CopyButton value={am.webhook_url} label={`Copy webhook URL for ${am.name}`} />
                  </span>
                  <dl>
                    <div>
                      <dt>Token</dt>
                      <dd className="pg-num">{am.token_prefix}...</dd>
                    </div>
                    <div>
                      <dt>Auto-resolve</dt>
                      <dd>{am.auto_resolve ? "Yes" : "No"}</dd>
                    </div>
                    <div>
                      <dt>Incidents on</dt>
                      <dd>
                        {am.default_monitor_id
                          ? (monitorNames.get(am.default_monitor_id) ?? "A monitor")
                          : "Organization"}
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <Dialog
        open={renaming !== null}
        onClose={() => setRenaming(null)}
        title="Rename channel"
        description="The new name shows in this list and in the monitor editor. Delivery does not change."
      >
        <form onSubmit={handleRename} className="space-y-4">
          <div>
            <label htmlFor="ch-rename" className="pg-label">
              Channel name
            </label>
            <input
              id="ch-rename"
              type="text"
              required
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              className="pg-input"
            />
          </div>
          {renameError && <ErrorLine>{renameError}</ErrorLine>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => setRenaming(null)} className="pg-btn pg-btn--secondary">
              Cancel
            </button>
            <button type="submit" disabled={savingRename} className="pg-btn pg-btn--primary">
              {savingRename ? "Saving..." : "Save name"}
            </button>
          </div>
        </form>
      </Dialog>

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

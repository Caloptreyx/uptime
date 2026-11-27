import {
  Bell,
  Check,
  Copy,
  Send,
  Trash2,
  Webhook,
} from "lucide-react";
import { useEffect, useState } from "react";
import { ArrowGlyph } from "../components/BrandMark";
import {
  type AlertManagerIntegrationItem,
  type ChannelItem,
  type CreateAlertManagerResponse,
  type MonitorItem,
  api,
} from "../lib/api";

export function IntegrationsPage() {
  const [channels, setChannels] = useState<ChannelItem[]>([]);
  const [alertManagers, setAlertManagers] = useState<
    AlertManagerIntegrationItem[]
  >([]);
  const [monitors, setMonitors] = useState<MonitorItem[]>([]);

  // Outbound channel form state
  const [name, setName] = useState("");
  const [type, setType] = useState("discord");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [botToken, setBotToken] = useState("");
  const [chatId, setChatId] = useState("");
  const [ntfyTopic, setNtfyTopic] = useState("");
  const [ntfyServer, setNtfyServer] = useState("https://ntfy.sh");
  const [appriseUrl, setAppriseUrl] = useState("");
  const [appriseTargets, setAppriseTargets] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpFrom, setSmtpFrom] = useState("");
  const [smtpTo, setSmtpTo] = useState("");
  const [feedback, setFeedback] = useState<{
    text: string;
    ok: boolean;
  } | null>(null);

  // Inbound AlertManager form state
  const [amName, setAmName] = useState("");
  const [amAutoResolve, setAmAutoResolve] = useState(true);
  const [amTitleTemplate, setAmTitleTemplate] = useState(
    "[{{severity}}] {{alertname}} ({{service}})",
  );
  const [amDefaultMonitor, setAmDefaultMonitor] = useState("");
  const [createdAm, setCreatedAm] = useState<CreateAlertManagerResponse | null>(
    null,
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const load = () => {
    api<ChannelItem[]>("/api/v1/channels").then(setChannels).catch(() => {});
    api<AlertManagerIntegrationItem[]>("/api/v1/integrations/alertmanager")
      .then(setAlertManagers)
      .catch(() => {});
    api<MonitorItem[]>("/api/v1/monitors").then(setMonitors).catch(() => {});
  };
  useEffect(load, []);

  const copyText = (key: string, value: string) => {
    navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    let config: Record<string, unknown> = {};
    if (type === "discord" || type === "slack" || type === "google_chat") {
      config = { webhook_url: webhookUrl.trim() };
    } else if (type === "webhook") {
      config = { url: webhookUrl.trim(), secret: secret.trim() || undefined };
    } else if (type === "telegram") {
      config = { bot_token: botToken.trim(), chat_id: chatId.trim() };
    } else if (type === "ntfy") {
      config = { server_url: ntfyServer.trim(), topic: ntfyTopic.trim() };
    } else if (type === "apprise") {
      config = {
        apprise_url: appriseUrl.trim(),
        urls: appriseTargets.trim() || undefined,
      };
    } else if (type === "smtp") {
      config = {
        host: smtpHost.trim(),
        port: 587,
        from: smtpFrom.trim(),
        to: smtpTo.trim(),
      };
    }

    await api("/api/v1/channels", {
      method: "POST",
      body: JSON.stringify({ name, channel_type: type, config }),
    });
    setName("");
    setWebhookUrl("");
    setAppriseUrl("");
    setAppriseTargets("");
    load();
  };

  const handleCreateAlertManager = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      const res = await api<CreateAlertManagerResponse>(
        "/api/v1/integrations/alertmanager",
        {
          method: "POST",
          body: JSON.stringify({
            name: amName.trim(),
            auto_resolve: amAutoResolve,
            title_template: amTitleTemplate.trim() || null,
            default_monitor_id: amDefaultMonitor || null,
          }),
        },
      );
      setCreatedAm(res);
      setAmName("");
      load();
    } catch (err) {
      setFeedback({
        text:
          err instanceof Error
            ? err.message
            : "Failed to create AlertManager integration",
        ok: false,
      });
    }
  };

  const handleDeleteAlertManager = async (id: string) => {
    if (!confirm("Delete this Prometheus AlertManager webhook receiver?")) {
      return;
    }
    await api(`/api/v1/integrations/alertmanager/${id}`, { method: "DELETE" });
    if (createdAm?.integration.id === id) setCreatedAm(null);
    load();
  };

  const handleTest = async (id: string) => {
    setFeedback(null);
    try {
      await api(`/api/v1/channels/${id}/test`, { method: "POST" });
      setFeedback({ text: "Test alert dispatched.", ok: true });
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : "Test delivery failed",
        ok: false,
      });
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this notification channel?")) return;
    await api(`/api/v1/channels/${id}`, { method: "DELETE" });
    load();
  };

  return (
    <div className="pg-enter space-y-6">
      <div>
        <h1 className="text-[28px] leading-[1.1] sm:text-[34px]">
          Notification &amp; alert integrations
        </h1>
        <p
          className="mt-1.5 text-[15px]"
          style={{ color: "var(--p-muted)" }}
        >
          Route outbound alerts to Discord, Slack, Google Chat, Apprise,
          Telegram, HMAC webhooks, ntfy, or SMTP — and ingest inbound Prometheus
          AlertManager webhooks.
        </p>
      </div>

      {/* Outbound Notification Channel Form */}
      <form onSubmit={handleCreate} className="pg-panel space-y-5 p-6">
        <h2 className="text-[17px] font-medium">
          Add outbound notification channel
        </h2>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label htmlFor="ch-name" className="pg-label">
              Channel name
            </label>
            <input
              id="ch-name"
              type="text"
              required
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
              <option value="discord">Discord webhook</option>
              <option value="slack">Slack webhook</option>
              <option value="google_chat">Google Chat webhook</option>
              <option value="apprise">Apprise gateway (90+ services)</option>
              <option value="webhook">Generic webhook (HMAC-SHA256)</option>
              <option value="telegram">Telegram bot</option>
              <option value="ntfy">ntfy</option>
              <option value="smtp">SMTP email</option>
            </select>
          </div>

          {(type === "discord" ||
            type === "slack" ||
            type === "google_chat" ||
            type === "webhook") && (
            <div>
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

          {type === "apprise" && (
            <>
              <div>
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
              <div className="md:col-span-3">
                <label htmlFor="ch-apprise-targets" className="pg-label">
                  Target URLs (optional if using stateful Apprise key)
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

          {type === "webhook" && (
            <div>
              <label htmlFor="ch-secret" className="pg-label">
                HMAC signing secret (optional)
              </label>
              <input
                id="ch-secret"
                type="text"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="whsec_..."
                className="pg-input font-mono"
              />
            </div>
          )}

          {type === "telegram" && (
            <>
              <div>
                <label htmlFor="ch-tg-token" className="pg-label">
                  Bot token
                </label>
                <input
                  id="ch-tg-token"
                  type="text"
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
                  placeholder="pulsegrid-ops"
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

        <button type="submit" className="pg-btn pg-btn--primary">
          <span>Save channel</span>
          <ArrowGlyph />
        </button>
      </form>

      {feedback && (
        <div
          role="status"
          className="rounded-[4px] border px-4 py-3 text-[14px]"
          style={{
            borderColor: feedback.ok
              ? "var(--st-up-line)"
              : "var(--st-down-line)",
            backgroundColor: feedback.ok
              ? "var(--st-up-bg)"
              : "var(--st-down-bg)",
            color: feedback.ok ? "var(--st-up)" : "var(--st-down)",
          }}
        >
          {feedback.text}
        </div>
      )}

      {/* Outbound channels list */}
      <section
        aria-label="Configured channels"
        className="pg-panel divide-y overflow-hidden"
        style={{ borderColor: "var(--p-line)" }}
      >
        {channels.length === 0 ? (
          <div
            className="px-6 py-10 text-center text-[15px]"
            style={{ color: "var(--p-muted)" }}
          >
            No outbound notification channels configured yet.
          </div>
        ) : (
          channels.map((ch) => (
            <div
              key={ch.id}
              className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
              style={{ borderColor: "var(--p-line)" }}
            >
              <div className="flex items-center gap-3">
                <Bell
                  className="h-4 w-4 shrink-0"
                  style={{ color: "var(--p-accent)" }}
                />
                <div>
                  <div className="text-[15px] font-medium">{ch.name}</div>
                  <div
                    className="mt-0.5 font-mono text-[12px]"
                    style={{ color: "var(--p-muted)" }}
                  >
                    {ch.channel_type}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleTest(ch.id)}
                  className="pg-btn pg-btn--secondary pg-btn--compact"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>Send test</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(ch.id)}
                  aria-label={`Delete channel ${ch.name}`}
                  className="pg-icon-btn"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))
        )}
      </section>

      {/* Inbound Prometheus AlertManager Receiver */}
      <section className="pg-panel space-y-5 p-6">
        <div className="flex items-start gap-3">
          <Webhook
            className="mt-0.5 h-5 w-5 shrink-0"
            style={{ color: "var(--p-accent)" }}
          />
          <div>
            <h2 className="text-[17px] font-medium">
              Prometheus AlertManager inbound webhooks
            </h2>
            <p
              className="mt-1 text-[14px]"
              style={{ color: "var(--p-muted)" }}
            >
              Receive AlertManager v4 webhook payloads, deduplicate by
              fingerprint, interpolate <code className="font-mono">{"{{label}}"}</code>{" "}
              templates, and auto-resolve incidents when alerts clear.
            </p>
          </div>
        </div>

        <form onSubmit={handleCreateAlertManager} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label htmlFor="am-name" className="pg-label">
                Receiver name
              </label>
              <input
                id="am-name"
                type="text"
                required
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
                <option value="">Org-level incidents</option>
                {monitors.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-[14px]">
            <input
              type="checkbox"
              checked={amAutoResolve}
              onChange={(e) => setAmAutoResolve(e.target.checked)}
              className="h-4 w-4 accent-[#c6f19d]"
            />
            <span style={{ color: "var(--p-muted)" }}>
              Automatically resolve matching open incidents when AlertManager
              sends <code className="font-mono">status: resolved</code>
            </span>
          </label>

          <button type="submit" className="pg-btn pg-btn--primary">
            <span>Create AlertManager receiver</span>
            <ArrowGlyph />
          </button>
        </form>

        {createdAm && (
          <div
            className="space-y-3 rounded-[6px] border p-4"
            style={{
              borderColor: "var(--st-up-line)",
              backgroundColor: "var(--p-bg)",
            }}
          >
            <div
              className="text-[14px] font-medium"
              style={{ color: "var(--p-accent)" }}
            >
              Bearer token generated (shown once) — {createdAm.integration.name}
            </div>
            <div className="flex items-center gap-2">
              <code
                className="flex-1 overflow-x-auto rounded-[4px] border px-3 py-2 font-mono text-[12px]"
                style={{ borderColor: "var(--p-line)" }}
              >
                {createdAm.webhook_url}
              </code>
              <button
                type="button"
                onClick={() => copyText("am-url", createdAm.webhook_url)}
                aria-label="Copy webhook URL"
                className="pg-btn pg-btn--secondary pg-btn--compact"
              >
                {copiedKey === "am-url" ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>URL</span>
              </button>
            </div>
            <div className="flex items-center gap-2">
              <code
                className="flex-1 overflow-x-auto rounded-[4px] border px-3 py-2 font-mono text-[12px]"
                style={{
                  borderColor: "var(--p-line)",
                  color: "var(--p-accent)",
                }}
              >
                {createdAm.raw_token}
              </code>
              <button
                type="button"
                onClick={() => copyText("am-tok", createdAm.raw_token)}
                aria-label="Copy bearer token"
                className="pg-btn pg-btn--secondary pg-btn--compact"
              >
                {copiedKey === "am-tok" ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>Token</span>
              </button>
            </div>
          </div>
        )}

        {alertManagers.length > 0 && (
          <div
            className="divide-y rounded-[6px] border"
            style={{ borderColor: "var(--p-line)" }}
          >
            {alertManagers.map((am) => (
              <div
                key={am.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                style={{ borderColor: "var(--p-line)" }}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-medium">{am.name}</span>
                    <span className="pg-chip font-mono">
                      {am.token_prefix}…
                    </span>
                    {am.auto_resolve && (
                      <span className="pg-chip">auto-resolve</span>
                    )}
                  </div>
                  <div
                    className="mt-0.5 truncate font-mono text-[12px]"
                    style={{ color: "var(--p-muted)" }}
                  >
                    POST {am.webhook_url}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteAlertManager(am.id)}
                  aria-label={`Delete AlertManager receiver ${am.name}`}
                  className="pg-icon-btn"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

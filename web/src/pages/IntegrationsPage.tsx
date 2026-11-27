import { Bell, Send, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ArrowGlyph } from "../components/BrandMark";
import { type ChannelItem, api } from "../lib/api";

export function IntegrationsPage() {
  const [channels, setChannels] = useState<ChannelItem[]>([]);
  const [name, setName] = useState("");
  const [type, setType] = useState("discord");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [botToken, setBotToken] = useState("");
  const [chatId, setChatId] = useState("");
  const [ntfyTopic, setNtfyTopic] = useState("");
  const [ntfyServer, setNtfyServer] = useState("https://ntfy.sh");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpFrom, setSmtpFrom] = useState("");
  const [smtpTo, setSmtpTo] = useState("");
  const [feedback, setFeedback] = useState<{
    text: string;
    ok: boolean;
  } | null>(null);

  const load = () => {
    api<ChannelItem[]>("/api/v1/channels").then(setChannels).catch(() => {});
  };
  useEffect(load, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    let config: Record<string, unknown> = {};
    if (type === "discord" || type === "slack") {
      config = { webhook_url: webhookUrl.trim() };
    } else if (type === "webhook") {
      config = { url: webhookUrl.trim(), secret: secret.trim() || undefined };
    } else if (type === "telegram") {
      config = { bot_token: botToken.trim(), chat_id: chatId.trim() };
    } else if (type === "ntfy") {
      config = { server_url: ntfyServer.trim(), topic: ntfyTopic.trim() };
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
          Notification integrations
        </h1>
        <p
          className="mt-1.5 text-[15px]"
          style={{ color: "var(--p-muted)" }}
        >
          Route outage, degradation, and recovery alerts to Discord, Slack,
          Telegram, HMAC webhooks, ntfy, or SMTP.
        </p>
      </div>

      <form onSubmit={handleCreate} className="pg-panel space-y-5 p-6">
        <h2 className="text-[17px] font-medium">Add notification channel</h2>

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
              <option value="webhook">Generic webhook (HMAC-SHA256)</option>
              <option value="telegram">Telegram bot</option>
              <option value="ntfy">ntfy</option>
              <option value="smtp">SMTP email</option>
            </select>
          </div>

          {(type === "discord" || type === "slack" || type === "webhook") && (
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
                placeholder="https://hooks.example.com/..."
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

      <section
        aria-label="Configured channels"
        className="pg-panel divide-y overflow-hidden"
        style={{ borderColor: "var(--p-line)" }}
      >
        {channels.length === 0 ? (
          <div
            className="px-6 py-12 text-center text-[15px]"
            style={{ color: "var(--p-muted)" }}
          >
            No notification channels configured yet.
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
    </div>
  );
}

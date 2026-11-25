import { Bell, Plus, Send, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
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
  const [feedback, setFeedback] = useState<string | null>(null);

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
      config = { host: smtpHost.trim(), port: 587, from: smtpFrom.trim(), to: smtpTo.trim() };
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
      setFeedback("Test alert sent successfully!");
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Test delivery failed");
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this notification channel?")) return;
    await api(`/api/v1/channels/${id}`, { method: "DELETE" });
    load();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Notification Integrations</h1>
        <p className="text-sm text-slate-400">
          Alert Discord, Slack, Telegram, HMAC Webhooks, ntfy, or SMTP on downtime, degradation, and recovery.
        </p>
      </div>

      <form
        onSubmit={handleCreate}
        className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/50 p-5"
      >
        <div className="text-sm font-semibold text-white">Add Notification Channel</div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Channel Name (e.g. #ops-alerts)"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          <select
            value={type}
            onChange={(e) => setType(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          >
            <option value="discord">Discord Webhook</option>
            <option value="slack">Slack Webhook</option>
            <option value="webhook">Generic Webhook (HMAC-SHA256)</option>
            <option value="telegram">Telegram Bot</option>
            <option value="ntfy">ntfy</option>
            <option value="smtp">SMTP Email</option>
          </select>

          {(type === "discord" || type === "slack" || type === "webhook") && (
            <input
              type="url"
              required
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="Webhook URL"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          )}
          {type === "webhook" && (
            <input
              type="text"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder="Optional HMAC signing secret"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          )}
          {type === "telegram" && (
            <>
              <input
                type="text"
                required
                value={botToken}
                onChange={(e) => setBotToken(e.target.value)}
                placeholder="Bot Token"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
              <input
                type="text"
                required
                value={chatId}
                onChange={(e) => setChatId(e.target.value)}
                placeholder="Chat ID"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </>
          )}
          {type === "ntfy" && (
            <>
              <input
                type="url"
                value={ntfyServer}
                onChange={(e) => setNtfyServer(e.target.value)}
                placeholder="https://ntfy.sh"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
              <input
                type="text"
                required
                value={ntfyTopic}
                onChange={(e) => setNtfyTopic(e.target.value)}
                placeholder="Topic name"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </>
          )}
          {type === "smtp" && (
            <>
              <input
                type="text"
                required
                value={smtpHost}
                onChange={(e) => setSmtpHost(e.target.value)}
                placeholder="SMTP host"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
              <input
                type="email"
                required
                value={smtpFrom}
                onChange={(e) => setSmtpFrom(e.target.value)}
                placeholder="From email"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
              <input
                type="email"
                required
                value={smtpTo}
                onChange={(e) => setSmtpTo(e.target.value)}
                placeholder="Recipient email"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </>
          )}
        </div>
        <button
          type="submit"
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" /> Save Channel
        </button>
      </form>

      {feedback && (
        <div className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-xs text-slate-200">
          {feedback}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/40 divide-y divide-slate-800/80">
        {channels.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No notification channels configured yet.
          </div>
        ) : (
          channels.map((ch) => (
            <div
              key={ch.id}
              className="flex items-center justify-between gap-4 px-5 py-4"
            >
              <div className="flex items-center gap-3">
                <Bell className="h-4 w-4 text-emerald-400" />
                <div>
                  <div className="font-semibold text-white">{ch.name}</div>
                  <div className="text-xs uppercase text-slate-400">
                    {ch.channel_type}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleTest(ch.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-emerald-500/50 hover:text-emerald-300"
                >
                  <Send className="h-3.5 w-3.5" /> Test
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(ch.id)}
                  className="rounded-lg p-1.5 text-slate-500 hover:text-rose-400"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

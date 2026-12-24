import { type FormEvent, useState } from "react";
import { ChannelIcon, channelKind } from "../../components/ChannelIcon";
import { Dialog } from "../../components/Dialog";
import { api } from "../../lib/api";

interface FieldSpec {
  /** Key in the channel's stored config. */
  key: string;
  label: string;
  type?: "text" | "url" | "password" | "number" | "email";
  required?: boolean;
  initial?: string;
  placeholder?: string;
  hint?: string;
  wide?: boolean;
  /** Sent exactly as typed (passwords may start or end with a space). */
  raw?: boolean;
}

const WEBHOOK = (placeholder: string): FieldSpec[] => [
  { key: "webhook_url", label: "Webhook URL", type: "url", required: true, placeholder, wide: true },
];

/** Channel kinds in picker order, with the config each one stores. */
const KINDS: Array<{ type: string; about: string; fields: FieldSpec[] }> = [
  { type: "slack", about: "An incoming webhook of your Slack app.", fields: WEBHOOK("https://hooks.slack.com/services/...") },
  { type: "discord", about: "A webhook of one Discord channel.", fields: WEBHOOK("https://discord.com/api/webhooks/...") },
  {
    type: "telegram",
    about: "Messages from your own bot.",
    fields: [
      { key: "bot_token", label: "Bot token", type: "password", required: true, placeholder: "123456:ABC-DEF..." },
      { key: "chat_id", label: "Chat ID", required: true, placeholder: "-1001234567890" },
    ],
  },
  {
    type: "google_chat",
    about: "A webhook of one Google Chat space.",
    fields: WEBHOOK("https://chat.googleapis.com/v1/spaces/..."),
  },
  {
    type: "ntfy",
    about: "Push messages to everyone subscribed to a topic.",
    fields: [
      { key: "server_url", label: "Server URL", type: "url", initial: "https://ntfy.sh", placeholder: "https://ntfy.sh" },
      { key: "topic", label: "Topic", required: true, placeholder: "uptime-ops" },
      { key: "token", label: "Access token (optional)", type: "password", placeholder: "tk_...", wide: true },
    ],
  },
  {
    type: "smtp",
    about: "Email through your own mail server.",
    fields: [
      { key: "host", label: "SMTP host", required: true, placeholder: "smtp.mailgun.org" },
      {
        key: "port",
        label: "Port",
        type: "number",
        required: true,
        initial: "587",
        hint: "465 uses implicit TLS. Other ports upgrade with STARTTLS.",
      },
      { key: "username", label: "Username (optional)" },
      { key: "password", label: "Password (optional)", type: "password", raw: true },
      { key: "from", label: "From address", type: "email", required: true, placeholder: "alerts@company.example" },
      { key: "to", label: "Recipient address", type: "email", required: true, placeholder: "oncall@company.example" },
    ],
  },
  {
    type: "webhook",
    about: "JSON to your own endpoint, signed with HMAC-SHA256 when you set a secret.",
    fields: [
      { key: "url", label: "Webhook URL", type: "url", required: true, placeholder: "https://hooks.example.com/...", wide: true },
      { key: "secret", label: "Signing secret (optional)", type: "password", placeholder: "whsec_...", wide: true },
    ],
  },
  {
    type: "apprise",
    about: "Your Apprise API server, which forwards to more than 90 services.",
    fields: [
      {
        key: "server_url",
        label: "Apprise endpoint",
        type: "url",
        required: true,
        placeholder: "https://apprise.internal/notify/ops",
        wide: true,
      },
      {
        key: "urls",
        label: "Target URLs (optional)",
        placeholder: "pover://user@token, gotify://host/token",
        hint: "Leave empty when the endpoint has a stored configuration key.",
        wide: true,
      },
    ],
  },
];

/** Add a notification channel: pick a kind, then its few settings. */
export function ChannelDialog({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add channel"
      description="A monitor with channels of its own alerts only those. A monitor with none alerts every enabled channel."
      width={760}
    >
      <ChannelForm onClose={onClose} onSaved={onSaved} />
    </Dialog>
  );
}

function ChannelForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [type, setType] = useState("slack");
  const [name, setName] = useState("");
  /** Values by `type.key`, so switching kinds and back keeps what was typed. */
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const kind = KINDS.find((k) => k.type === type) ?? KINDS[0];
  const valueOf = (f: FieldSpec) => values[`${type}.${f.key}`] ?? f.initial ?? "";

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const config: Record<string, unknown> = {};
    for (const f of kind.fields) {
      const v = f.raw ? valueOf(f) : valueOf(f).trim();
      if (v || f.required) config[f.key] = f.type === "number" ? Number(v) : v;
    }
    setSaving(true);
    try {
      await api("/api/v1/channels", { method: "POST", body: JSON.stringify({ name, channel_type: type, config }) });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the channel");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-5">
      <fieldset>
        <legend className="sr-only">Kind</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {KINDS.map((k) => (
            <label key={k.type} className="pg-choice">
              <input
                type="radio"
                name="ch-type"
                value={k.type}
                checked={type === k.type}
                onChange={() => {
                  setType(k.type);
                  setError(null);
                }}
                className="sr-only"
              />
              <ChannelIcon type={k.type} />
              <span className="font-semibold">{channelKind(k.type).label}</span>
            </label>
          ))}
        </div>
        <p className="mt-3" aria-live="polite">
          {kind.about}
        </p>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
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
        {kind.fields.map((f) => {
          const id = `ch-${type}-${f.key}`;
          return (
            <div key={id} className={f.wide ? "sm:col-span-2" : undefined}>
              <label htmlFor={id} className="pg-label">
                {f.label}
              </label>
              <input
                id={id}
                type={f.type ?? "text"}
                required={f.required}
                {...(f.type === "number" ? { min: 1, max: 65535 } : {})}
                autoComplete={f.type === "password" ? "new-password" : "off"}
                value={valueOf(f)}
                onChange={(e) => setValues((v) => ({ ...v, [`${type}.${f.key}`]: e.target.value }))}
                placeholder={f.placeholder}
                aria-describedby={f.hint ? `${id}-hint` : undefined}
                className={`pg-input ${f.type === "email" || f.type === "number" ? "" : "font-mono"}`}
              />
              {f.hint && (
                <p id={`${id}-hint`} className="pg-hint">
                  {f.hint}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {error && (
        <p role="alert" className="pg-field-error">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onClose} className="pg-btn pg-btn--secondary">
          Cancel
        </button>
        <button type="submit" disabled={saving} className="pg-btn pg-btn--primary">
          {saving ? "Saving" : "Save channel"}
        </button>
      </div>
    </form>
  );
}

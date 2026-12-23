import { Bell, BellOff, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ChannelIcon, channelKind } from "../components/ChannelIcon";
import { CopyButton } from "../components/CopyButton";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { Notice } from "../components/Notice";
import { PageHeader, Section } from "../components/PageHeader";
import { StatusGlyph, StatusText, uiState } from "../components/StatusBadge";
import { type AlertManagerIntegrationItem, type ChannelItem, type ChannelUsage, api } from "../lib/api";
import { plural } from "../lib/format";
import { useMonitorData } from "../lib/monitor-data";
import { ChannelDialog } from "./notifications/ChannelDialog";
import { ReceiverDialog } from "./notifications/ReceiverDialog";

/** Host plus a masked path, so a channel never prints a webhook secret in full. */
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
  if (ch.channel_type === "ntfy" && c.topic) {
    return { shown: `${c.server_url ? maskUrl(c.server_url) : "ntfy.sh"}/${c.topic}` };
  }
  const url = c.webhook_url ?? c.url ?? c.server_url ?? c.apprise_url;
  if (url) return { shown: maskUrl(url), copy: url };
  if (ch.channel_type === "telegram" && c.chat_id) return { shown: `Chat ${c.chat_id}` };
  if (ch.channel_type === "smtp" && c.to) return { shown: c.to };
  return null;
}

type PendingDelete = { kind: "channel" | "receiver"; id: string; name: string };
type Result = { pending?: boolean; text?: string; ok?: boolean };

export function IntegrationsPage() {
  const { monitors } = useMonitorData();
  const [channels, setChannels] = useState<ChannelItem[] | null>(null);
  const [receivers, setReceivers] = useState<AlertManagerIntegrationItem[] | null>(null);
  const [usage, setUsage] = useState<Record<string, ChannelUsage>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [adding, setAdding] = useState<"channel" | "receiver" | null>(null);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [renaming, setRenaming] = useState<ChannelItem | null>(null);
  const [newName, setNewName] = useState("");
  const [removing, setRemoving] = useState<PendingDelete | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    const fail = (err: unknown) => setLoadError(err instanceof Error ? err.message : "Could not load the channels");
    setLoadError(null);
    api<ChannelItem[]>("/api/v1/channels")
      .then((list) => {
        setChannels(list);
        // Which monitors alert through each channel; a failed lookup just leaves the line out.
        Promise.allSettled(list.map((ch) => api<ChannelUsage>(`/api/v1/channels/${ch.id}/monitors`))).then((all) => {
          const next: Record<string, ChannelUsage> = {};
          for (const r of all) if (r.status === "fulfilled") next[r.value.channel_id] = r.value;
          setUsage(next);
        });
      })
      .catch((err) => {
        setChannels((prev) => prev ?? []);
        fail(err);
      });
    api<AlertManagerIntegrationItem[]>("/api/v1/integrations/alertmanager")
      .then(setReceivers)
      .catch((err) => {
        setReceivers((prev) => prev ?? []);
        fail(err);
      });
  };
  useEffect(load, []);

  const report = (id: string, r: Result) => setResults((s) => ({ ...s, [id]: r }));

  const sendTest = async (ch: ChannelItem) => {
    report(ch.id, { pending: true });
    try {
      await api(`/api/v1/channels/${ch.id}/test`, { method: "POST" });
      report(ch.id, { text: "Test alert sent.", ok: true });
    } catch (err) {
      report(ch.id, { text: err instanceof Error ? err.message : "Test delivery failed", ok: false });
    }
  };

  const toggle = async (ch: ChannelItem) => {
    try {
      await api(`/api/v1/channels/${ch.id}`, { method: "PATCH", body: JSON.stringify({ enabled: !ch.enabled }) });
      report(ch.id, { text: ch.enabled ? "Turned off. It gets no alerts." : "Turned on.", ok: true });
      load();
    } catch (err) {
      report(ch.id, { text: err instanceof Error ? err.message : "Could not update the channel", ok: false });
    }
  };

  const inDialog = async (request: () => Promise<unknown>, fallback: string, done: () => void) => {
    setDialogError(null);
    setBusy(true);
    try {
      await request();
      done();
      load();
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  };

  const rename = (e: FormEvent) => {
    e.preventDefault();
    if (!renaming) return;
    void inDialog(
      () => api(`/api/v1/channels/${renaming.id}`, { method: "PATCH", body: JSON.stringify({ name: newName.trim() }) }),
      "Could not rename the channel",
      () => setRenaming(null),
    );
  };

  const remove = () => {
    if (!removing) return;
    const path = removing.kind === "channel" ? "channels" : "integrations/alertmanager";
    void inDialog(
      () => api(`/api/v1/${path}/${removing.id}`, { method: "DELETE" }),
      "Could not delete it",
      () => setRemoving(null),
    );
  };

  const ask = (d: PendingDelete) => {
    setDialogError(null);
    setRemoving(d);
  };

  const addChannel = (
    <button type="button" onClick={() => setAdding("channel")} className="pg-btn pg-btn--primary">
      Add channel
    </button>
  );
  const enabled = channels?.filter((c) => c.enabled).length ?? 0;

  return (
    <div className="space-y-9">
      <PageHeader
        title="Notifications"
        description="Uptime alerts these channels when a monitor goes down, degrades or recovers."
        actions={channels && channels.length > 0 && addChannel}
      />

      {loadError && (
        <Notice
          tone="down"
          action={
            <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
              Try again
            </button>
          }
        >
          {loadError}
        </Notice>
      )}

      <Section
        id="channels-title"
        title="Channels"
        aside={channels && channels.length > 0 && <span className="pg-num">{`${enabled} of ${channels.length} on`}</span>}
      >
        {channels === null ? (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" role="status" aria-label="Loading channels">
            {[0, 1, 2].map((i) => (
              <div key={i} className="pg-skeleton h-52" />
            ))}
          </div>
        ) : channels.length === 0 ? (
          <div className="pg-panel">
            <EmptyState title="Nobody hears about an outage yet" action={addChannel}>
              Send alerts to Slack, Discord, Telegram, Google Chat, ntfy, email, a webhook or Apprise.
            </EmptyState>
          </div>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {channels.map((ch) => {
              const target = channelTarget(ch);
              const result = results[ch.id];
              return (
                <li key={ch.id} className="pg-panel flex flex-col p-5">
                  <div className="flex items-start gap-3">
                    <ChannelIcon type={ch.channel_type} size={32} />
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate text-[19px] leading-tight">{ch.name}</h3>
                      <p className="pg-muted truncate">{channelKind(ch.channel_type).label}</p>
                    </div>
                    <StatusText state={ch.enabled ? "up" : "paused"} label={ch.enabled ? "On" : "Off"} />
                  </div>
                  <div className="mt-3 flex min-h-[38px] items-center justify-between gap-2 border-t border-[var(--p-line)] pt-2">
                    <span className="truncate font-mono text-[14px]">{target?.shown ?? "Destination hidden"}</span>
                    {target?.copy && <CopyButton value={target.copy} label={`Copy the URL of ${ch.name}`} />}
                  </div>
                  <Usage usage={usage[ch.id]} />
                  <div className="mt-auto flex items-center gap-2 pt-4">
                    <button
                      type="button"
                      onClick={() => sendTest(ch)}
                      disabled={result?.pending}
                      className="pg-btn pg-btn--secondary flex-1"
                    >
                      {result?.pending ? "Sending" : "Send test"}
                    </button>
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
                            setDialogError(null);
                            setNewName(ch.name);
                            setRenaming(ch);
                          },
                        },
                        {
                          label: ch.enabled ? "Turn off" : "Turn on",
                          icon: ch.enabled ? BellOff : Bell,
                          onSelect: () => toggle(ch),
                        },
                        { separator: true },
                        {
                          label: "Delete channel",
                          icon: Trash2,
                          danger: true,
                          onSelect: () => ask({ kind: "channel", id: ch.id, name: ch.name }),
                        },
                      ]}
                    >
                      <MoreHorizontal aria-hidden="true" />
                    </Menu>
                  </div>
                  <div aria-live="polite">
                    {result?.text && (
                      <p className="mt-3">
                        <StatusText
                          state={result.ok ? "up" : "down"}
                          label={result.text}
                          className="!whitespace-normal [overflow-wrap:anywhere]"
                        />
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section
        id="am-title"
        title={
          <span className="inline-flex items-center gap-2.5">
            <img src="/icons/prometheus.svg" alt="" width={22} height={22} />
            AlertManager receivers
          </span>
        }
        aside={
          receivers &&
          receivers.length > 0 && (
            <button type="button" onClick={() => setAdding("receiver")} className="pg-btn pg-btn--secondary">
              Add receiver
            </button>
          )
        }
      >
        <div className="pg-panel overflow-hidden">
          {receivers === null ? (
            <div className="pg-skeleton m-5 h-16" />
          ) : receivers.length === 0 ? (
            <EmptyState
              title="No receiver"
              action={
                <button type="button" onClick={() => setAdding("receiver")} className="pg-btn pg-btn--secondary">
                  Add receiver
                </button>
              }
            >
              A receiver turns firing Prometheus alerts into incidents here, and resolves them when the alert clears.
            </EmptyState>
          ) : (
            <table className="pg-table pg-table--stack">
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
                {receivers.map((am) => (
                  <tr key={am.id}>
                    <td className="font-semibold">{am.name}</td>
                    <td data-label="Webhook URL" className="md:max-w-[210px]">
                      <span className="flex min-w-0 items-center gap-1">
                        <span className="truncate font-mono text-[14px]">{maskUrl(am.webhook_url)}</span>
                        <CopyButton value={am.webhook_url} label={`Copy the webhook URL of ${am.name}`} />
                      </span>
                    </td>
                    <td data-label="Token" className="font-mono text-[14px]">
                      {am.token_prefix}...
                    </td>
                    <td data-label="Incidents on">
                      {am.default_monitor_id
                        ? (monitors?.find((m) => m.id === am.default_monitor_id)?.name ?? "A monitor")
                        : "Organization"}
                    </td>
                    <td data-label="Auto-resolve">{am.auto_resolve ? "Yes" : "No"}</td>
                    <td data-label="State">
                      <StatusText state={am.enabled ? "up" : "paused"} label={am.enabled ? "On" : "Off"} />
                    </td>
                    <td className="pg-right">
                      <button
                        type="button"
                        className="pg-icon-btn"
                        aria-label={`Delete receiver ${am.name}`}
                        onClick={() => ask({ kind: "receiver", id: am.id, name: am.name })}
                      >
                        <Trash2 aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Section>

      <ChannelDialog open={adding === "channel"} onClose={() => setAdding(null)} onSaved={load} />
      <ReceiverDialog
        open={adding === "receiver"}
        onClose={() => setAdding(null)}
        onSaved={load}
        monitors={monitors ?? []}
      />

      <Dialog
        open={renaming !== null}
        onClose={() => setRenaming(null)}
        title="Rename channel"
        description="Only the name changes. Alerts keep going to the same place."
      >
        <form onSubmit={rename} className="space-y-4">
          <div>
            <label htmlFor="ch-rename" className="pg-label">
              Channel name
            </label>
            <input
              id="ch-rename"
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="pg-input"
            />
            {dialogError && (
              <p role="alert" className="pg-field-error">
                {dialogError}
              </p>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => setRenaming(null)} className="pg-btn pg-btn--secondary">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="pg-btn pg-btn--primary">
              {busy ? "Saving" : "Save name"}
            </button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={`Delete ${removing?.name ?? ""}?`}
        description={
          removing?.kind === "receiver"
            ? "Its token stops working and AlertManager alerts sent to it no longer open incidents."
            : "Alerts stop going there. Monitors that use only this channel fall back to every enabled channel."
        }
      >
        {dialogError && (
          <p role="alert" className="pg-field-error mb-3">
            {dialogError}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => setRemoving(null)} className="pg-btn pg-btn--secondary">
            Cancel
          </button>
          <button type="button" onClick={remove} disabled={busy} className="pg-btn pg-btn--danger">
            {busy ? "Deleting" : `Delete ${removing?.kind ?? ""}`}
          </button>
        </div>
      </Dialog>
    </div>
  );
}

/** Which monitors alert through a channel: a count that opens to the names. */
function Usage({ usage }: { usage: ChannelUsage | undefined }) {
  if (!usage) return <div className="pg-skeleton mt-3 h-5 w-40" />;
  const own = usage.attached.length;
  const rest = usage.fallback.length;
  if (own + rest === 0) {
    return <p className="pg-muted mt-2">No monitor alerts here.</p>;
  }
  const list = (title: string, monitors: ChannelUsage["attached"]) =>
    monitors.length > 0 && (
      <div>
        <p className="pg-muted text-[14px]">{title}</p>
        <ul className="mt-1 space-y-1">
          {monitors.map((m) => (
            <li key={m.id}>
              <Link to={`/monitors/${m.id}`} className="pg-link">
                <StatusGlyph state={uiState(m.status, m.paused)} size={9} />
                {m.name}
                <span className="sr-only">, {uiState(m.status, m.paused)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    );
  return (
    <details className="mt-2">
      <summary className="pg-link min-h-[30px] list-none">
        {plural(own + rest, "monitor")}
        {!usage.enabled && own > 0 ? ", muted" : ""}
      </summary>
      <div className="mt-2 space-y-3">
        {list(usage.enabled ? "Attached to this channel" : "Attached, muted while the channel is off", usage.attached)}
        {list("Without a channel of their own", usage.fallback)}
      </div>
    </details>
  );
}

import { type FormEvent, useState } from "react";
import { CopyField } from "../../components/CopyField";
import { Dialog } from "../../components/Dialog";
import { type CreateAlertManagerResponse, type MonitorItem, api } from "../../lib/api";

/** Add a Prometheus AlertManager receiver; its token is shown once, in the same dialog. */
export function ReceiverDialog({
  open,
  onClose,
  onSaved,
  monitors,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  monitors: MonitorItem[];
}) {
  const [name, setName] = useState("");
  const [autoResolve, setAutoResolve] = useState(true);
  const [template, setTemplate] = useState("[{{severity}}] {{alertname}} ({{service}})");
  const [monitorId, setMonitorId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState<CreateAlertManagerResponse | null>(null);

  const close = () => {
    setCreated(null);
    setError(null);
    onClose();
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const res = await api<CreateAlertManagerResponse>("/api/v1/integrations/alertmanager", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          auto_resolve: autoResolve,
          title_template: template.trim() || null,
          default_monitor_id: monitorId || null,
        }),
      });
      setCreated(res);
      setName("");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the receiver");
    } finally {
      setSaving(false);
    }
  };

  if (created) {
    return (
      <Dialog
        open={open}
        onClose={close}
        sticky
        title="Copy the token now"
        description={`Uptime shows it once. In AlertManager, point a webhook config at the URL and send the token of ${created.integration.name} in the Authorization header.`}
        width={680}
      >
        <div className="space-y-4">
          <CopyField label="Webhook URL" value={created.webhook_url} />
          <CopyField label="Bearer token" value={created.raw_token} />
          <div className="flex justify-end">
            <button type="button" onClick={close} className="pg-btn pg-btn--primary">
              I saved the token
            </button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Add receiver"
      description="Prometheus AlertManager posts to it, and firing alerts become incidents. Repeated alerts with one fingerprint stay one incident."
    >
      <form onSubmit={save} className="space-y-4">
        <div>
          <label htmlFor="am-name" className="pg-label">
            Receiver name
          </label>
          <input
            id="am-name"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="k8s-prod-alertmanager"
            className="pg-input"
          />
        </div>
        <div>
          <label htmlFor="am-template" className="pg-label">
            Incident title (optional)
          </label>
          <input
            id="am-template"
            type="text"
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            placeholder="[{{severity}}] {{alertname}} ({{instance}})"
            aria-describedby="am-template-hint"
            className="pg-input font-mono"
          />
          <p id="am-template-hint" className="pg-hint">
            Words in double braces are filled from the alert's labels.
          </p>
        </div>
        <div>
          <label htmlFor="am-monitor" className="pg-label">
            Attach incidents to
          </label>
          <select id="am-monitor" value={monitorId} onChange={(e) => setMonitorId(e.target.value)} className="pg-select">
            <option value="">No monitor, the organization</option>
            {monitors.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </div>
        <label className="flex min-h-[44px] cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={autoResolve}
            onChange={(e) => setAutoResolve(e.target.checked)}
            className="pg-check"
          />
          Resolve the incident when AlertManager reports the alert as resolved
        </label>
        {error && (
          <p role="alert" className="pg-field-error">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close} className="pg-btn pg-btn--secondary">
            Cancel
          </button>
          <button type="submit" disabled={saving} className="pg-btn pg-btn--primary">
            {saving ? "Creating" : "Create receiver"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

import { type FormEvent, useEffect, useState } from "react";
import { Dialog } from "../../components/Dialog";
import { type IncidentDetail, type IncidentItem, type MonitorItem, api } from "../../lib/api";

const SEVERITIES: Array<[string, string]> = [
  ["minor", "Minor: slower or partly affected"],
  ["major", "Major: a service does not work"],
  ["critical", "Critical: most things do not work"],
];

function SeveritySelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label htmlFor={id} className="pg-label">
        Severity
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="pg-select">
        {SEVERITIES.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}

function Actions({ error, busy, label, busyLabel, onCancel }: { error: string | null; busy: boolean; label: string; busyLabel: string; onCancel: () => void }) {
  return (
    <>
      {error && (
        <p role="alert" className="pg-field-error">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} className="pg-btn pg-btn--secondary">
          Cancel
        </button>
        <button type="submit" disabled={busy} className="pg-btn pg-btn--primary">
          {busy ? busyLabel : label}
        </button>
      </div>
    </>
  );
}

/** Declare an incident by hand. It starts as investigating. */
export function DeclareDialog({
  open,
  onClose,
  onCreated,
  monitors,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (created: IncidentDetail) => void;
  monitors: MonitorItem[];
}) {
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState("major");
  const [monitorId, setMonitorId] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const created = await api<IncidentDetail>("/api/v1/incidents", {
        method: "POST",
        body: JSON.stringify({ title, severity, status: "investigating", message, monitor_id: monitorId || null }),
      });
      setTitle("");
      setMessage("");
      setMonitorId("");
      onCreated(created);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not declare the incident");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Declare incident"
      description="For a problem Uptime cannot see by itself. It shows on your status pages as investigating."
    >
      <form onSubmit={create} className="space-y-4">
        <div>
          <label htmlFor="inc-title" className="pg-label">
            Title
          </label>
          <input
            id="inc-title"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Elevated API timeouts in eu-central"
            className="pg-input"
          />
        </div>
        <SeveritySelect id="inc-severity" value={severity} onChange={setSeverity} />
        {monitors.length > 0 && (
          <div>
            <label htmlFor="inc-monitor" className="pg-label">
              Affected monitor
            </label>
            <select
              id="inc-monitor"
              value={monitorId}
              onChange={(e) => setMonitorId(e.target.value)}
              aria-describedby="inc-monitor-hint"
              className="pg-select"
            >
              <option value="">None in particular</option>
              {monitors.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
            <p id="inc-monitor-hint" className="pg-hint">
              Subscribers of the status pages with this monitor are told. With none, every status page is.
            </p>
          </div>
        )}
        <div>
          <label htmlFor="inc-message" className="pg-label">
            First update
          </label>
          <textarea
            id="inc-message"
            required
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="What is affected and what you are checking."
            className="pg-textarea"
          />
        </div>
        <Actions error={error} busy={busy} label="Declare incident" busyLabel="Declaring" onCancel={onClose} />
      </form>
    </Dialog>
  );
}

/** Change an incident's title or severity. */
export function EditDialog({
  incident,
  onClose,
  onSaved,
}: {
  incident: IncidentItem | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState("major");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: fill the form once per opened incident
  useEffect(() => {
    if (!incident) return;
    setTitle(incident.title);
    setSeverity(incident.severity);
    setError(null);
  }, [incident?.id]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!incident) return;
    setError(null);
    setBusy(true);
    try {
      await api(`/api/v1/incidents/${incident.id}`, { method: "PATCH", body: JSON.stringify({ title, severity }) });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the incident");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={incident !== null} onClose={onClose} title="Edit incident">
      <form onSubmit={save} className="space-y-4">
        <div>
          <label htmlFor="edit-inc-title" className="pg-label">
            Title
          </label>
          <input
            id="edit-inc-title"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="pg-input"
          />
        </div>
        <SeveritySelect id="edit-inc-sev" value={severity} onChange={setSeverity} />
        <Actions error={error} busy={busy} label="Save changes" busyLabel="Saving" onCancel={onClose} />
      </form>
    </Dialog>
  );
}

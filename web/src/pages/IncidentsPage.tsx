import { AlertTriangle, CheckCircle2, Pencil } from "lucide-react";
import { useEffect, useState } from "react";
import { ArrowGlyph } from "../components/BrandMark";
import { type IncidentDetail, type IncidentItem, api } from "../lib/api";

export function IncidentsPage({ liveTick }: { liveTick: number }) {
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [selected, setSelected] = useState<IncidentDetail | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState("major");
  const [message, setMessage] = useState("");
  const [updateStatus, setUpdateStatus] = useState("identified");
  const [updateMsg, setUpdateMsg] = useState("");
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editSeverity, setEditSeverity] = useState("major");

  const load = () => {
    api<IncidentItem[]>("/api/v1/incidents").then(setIncidents).catch(() => {});
  };
  useEffect(load, [liveTick]);

  const openDetail = async (id: string) => {
    const d = await api<IncidentDetail>(`/api/v1/incidents/${id}`);
    setSelected(d);
    setEditing(false);
    setEditTitle(d.title);
    setEditSeverity(d.severity);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    await api(`/api/v1/incidents/${selected.id}`, {
      method: "PATCH",
      body: JSON.stringify({ title: editTitle, severity: editSeverity }),
    });
    setEditing(false);
    await openDetail(selected.id);
    load();
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const created = await api<IncidentDetail>("/api/v1/incidents", {
      method: "POST",
      body: JSON.stringify({
        title,
        severity,
        status: "investigating",
        message,
      }),
    });
    setShowNew(false);
    setTitle("");
    setMessage("");
    setSelected(created);
    load();
  };

  const handlePostUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    await api(`/api/v1/incidents/${selected.id}/updates`, {
      method: "POST",
      body: JSON.stringify({ status: updateStatus, message: updateMsg }),
    });
    setUpdateMsg("");
    await openDetail(selected.id);
    load();
  };

  return (
    <div className="pg-enter space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-[1.1] sm:text-[34px]">Incidents</h1>
          <p
            className="mt-1.5 text-[15px]"
            style={{ color: "var(--p-muted)" }}
          >
            Opened automatically on multi-region quorum failures, AlertManager
            webhooks, or declared manually for status pages.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowNew((s) => !s)}
          className="pg-btn pg-btn--primary"
        >
          <span>{showNew ? "Close form" : "Declare incident"}</span>
          {!showNew && <ArrowGlyph />}
        </button>
      </div>

      {showNew && (
        <form onSubmit={handleCreate} className="pg-panel space-y-4 p-6">
          <h2 className="text-[17px] font-medium">Declare incident</h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="md:col-span-2">
              <label htmlFor="inc-title" className="pg-label">
                Incident title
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
            <div>
              <label htmlFor="inc-severity" className="pg-label">
                Severity
              </label>
              <select
                id="inc-severity"
                value={severity}
                onChange={(e) => setSeverity(e.target.value)}
                className="pg-select"
              >
                <option value="minor">Minor</option>
                <option value="major">Major</option>
                <option value="critical">Critical</option>
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="inc-message" className="pg-label">
              Initial status update
            </label>
            <textarea
              id="inc-message"
              required
              rows={2}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Describe impact and current investigation status."
              className="pg-textarea"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowNew(false)}
              className="pg-btn pg-btn--secondary pg-btn--compact"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="pg-btn pg-btn--danger pg-btn--compact"
            >
              Create incident
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        {/* Incident list */}
        <section
          aria-label="Incident list"
          className="pg-panel divide-y overflow-hidden lg:col-span-2"
          style={{ borderColor: "var(--p-line)" }}
        >
          {incidents.length === 0 ? (
            <div
              className="px-6 py-12 text-center text-[15px]"
              style={{ color: "var(--p-muted)" }}
            >
              No incidents recorded.
            </div>
          ) : (
            incidents.map((inc) => {
              const isSelected = selected?.id === inc.id;
              return (
                <button
                  key={inc.id}
                  type="button"
                  onClick={() => openDetail(inc.id)}
                  className="w-full px-5 py-4 text-left transition"
                  style={{
                    borderColor: "var(--p-line)",
                    backgroundColor: isSelected
                      ? "var(--p-active)"
                      : "transparent",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[15px] font-medium">
                      {inc.title}
                    </span>
                    {inc.resolved_at ? (
                      <CheckCircle2
                        className="h-4 w-4 shrink-0"
                        style={{ color: "var(--st-up)" }}
                      />
                    ) : (
                      <AlertTriangle
                        className="h-4 w-4 shrink-0"
                        style={{ color: "var(--st-down)" }}
                      />
                    )}
                  </div>
                  <div
                    className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[12px]"
                    style={{ color: "var(--p-muted)" }}
                  >
                    <span className="capitalize">{inc.status}</span>
                    <span>·</span>
                    <span>{new Date(inc.started_at).toLocaleString()}</span>
                  </div>
                </button>
              );
            })
          )}
        </section>

        {/* Timeline detail */}
        <section
          aria-label="Incident timeline"
          className="pg-panel p-6 lg:col-span-3"
        >
          {!selected ? (
            <div
              className="py-12 text-center text-[15px]"
              style={{ color: "var(--p-muted)" }}
            >
              Select an incident to inspect its timeline or post an update.
            </div>
          ) : (
            <div className="space-y-6">
              {editing ? (
                <form
                  onSubmit={handleSaveEdit}
                  className="space-y-3 rounded-[6px] border p-4"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="sm:col-span-2">
                      <label htmlFor="edit-inc-title" className="pg-label">
                        Incident title
                      </label>
                      <input
                        id="edit-inc-title"
                        type="text"
                        required
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        className="pg-input"
                      />
                    </div>
                    <div>
                      <label htmlFor="edit-inc-sev" className="pg-label">
                        Severity
                      </label>
                      <select
                        id="edit-inc-sev"
                        value={editSeverity}
                        onChange={(e) => setEditSeverity(e.target.value)}
                        className="pg-select"
                      >
                        <option value="minor">Minor</option>
                        <option value="major">Major</option>
                        <option value="critical">Critical</option>
                      </select>
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditing(false)}
                      className="pg-btn pg-btn--secondary pg-btn--compact"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="pg-btn pg-btn--primary pg-btn--compact"
                    >
                      Save changes
                    </button>
                  </div>
                </form>
              ) : (
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-[20px] font-medium">
                      {selected.title}
                    </h2>
                    <p
                      className="mt-1 font-mono text-[13px] capitalize"
                      style={{ color: "var(--p-muted)" }}
                    >
                      Severity {selected.severity} · Status {selected.status} ·
                      Started {new Date(selected.started_at).toLocaleString()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setEditTitle(selected.title);
                      setEditSeverity(selected.severity);
                      setEditing(true);
                    }}
                    className="pg-btn pg-btn--secondary pg-btn--compact"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>Edit</span>
                  </button>
                </div>
              )}

              <div
                className="space-y-4 border-l-2 pl-4"
                style={{ borderColor: "var(--p-line-strong)" }}
              >
                {selected.updates.map((u) => (
                  <div key={u.id} className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-[13px]">
                      <span className="pg-chip capitalize">{u.status}</span>
                      <span
                        className="font-mono text-[12px]"
                        style={{ color: "var(--p-muted)" }}
                      >
                        {new Date(u.created_at).toLocaleString()}
                      </span>
                      {u.created_by && (
                        <span style={{ color: "var(--p-muted)" }}>
                          by {u.created_by}
                        </span>
                      )}
                    </div>
                    <p className="text-[15px] leading-[1.55]">{u.message}</p>
                  </div>
                ))}
              </div>

              <form
                onSubmit={handlePostUpdate}
                className="space-y-3 border-t pt-5"
                style={{ borderColor: "var(--p-line)" }}
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[160px_1fr_auto] sm:items-end">
                  <div>
                    <label htmlFor="upd-status" className="pg-label">
                      Next status
                    </label>
                    <select
                      id="upd-status"
                      value={updateStatus}
                      onChange={(e) => setUpdateStatus(e.target.value)}
                      className="pg-select"
                    >
                      <option value="investigating">Investigating</option>
                      <option value="acknowledged">Acknowledged</option>
                      <option value="identified">Identified</option>
                      <option value="monitoring">Monitoring</option>
                      <option value="resolved">Resolved</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="upd-msg" className="pg-label">
                      Update message
                    </label>
                    <input
                      id="upd-msg"
                      type="text"
                      required
                      value={updateMsg}
                      onChange={(e) => setUpdateMsg(e.target.value)}
                      placeholder="Root cause isolated to ingress pool."
                      className="pg-input"
                    />
                  </div>
                  <button type="submit" className="pg-btn pg-btn--primary">
                    Post update
                  </button>
                </div>
              </form>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

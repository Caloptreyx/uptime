import { AlertTriangle, CheckCircle2, Plus } from "lucide-react";
import { useEffect, useState } from "react";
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

  const load = () => {
    api<IncidentItem[]>("/api/v1/incidents").then(setIncidents).catch(() => {});
  };
  useEffect(load, [liveTick]);

  const openDetail = async (id: string) => {
    const d = await api<IncidentDetail>(`/api/v1/incidents/${id}`);
    setSelected(d);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const created = await api<IncidentDetail>("/api/v1/incidents", {
      method: "POST",
      body: JSON.stringify({ title, severity, status: "investigating", message }),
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
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">Incidents</h1>
          <p className="text-sm text-slate-400">
            Auto-opened on multi-region quorum failures and manually publishable to status pages.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowNew((s) => !s)}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" /> Declare Incident
        </button>
      </div>

      {showNew && (
        <form
          onSubmit={handleCreate}
          className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/60 p-5"
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Incident title"
              className="md:col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
            <select
              value={severity}
              onChange={(e) => setSeverity(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            >
              <option value="minor">Minor</option>
              <option value="major">Major</option>
              <option value="critical">Critical</option>
            </select>
          </div>
          <textarea
            required
            rows={2}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Initial status message..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowNew(false)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
            >
              Create Incident
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        <div className="lg:col-span-2 overflow-hidden rounded-xl border border-slate-800 bg-slate-900/40 divide-y divide-slate-800/80">
          {incidents.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No incidents recorded. All clear!
            </div>
          ) : (
            incidents.map((inc) => (
              <button
                key={inc.id}
                type="button"
                onClick={() => openDetail(inc.id)}
                className={`w-full px-4 py-3.5 text-left transition hover:bg-slate-900 ${
                  selected?.id === inc.id ? "bg-slate-900" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-semibold text-white">
                    {inc.title}
                  </span>
                  {inc.resolved_at ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                  )}
                </div>
                <div className="mt-1 flex items-center gap-2 text-xs text-slate-500">
                  <span className="uppercase">{inc.status}</span>
                  <span>·</span>
                  <span>{new Date(inc.started_at).toLocaleString()}</span>
                </div>
              </button>
            ))
          )}
        </div>

        <div className="lg:col-span-3 rounded-xl border border-slate-800 bg-slate-900/40 p-5">
          {!selected ? (
            <div className="p-10 text-center text-sm text-slate-500">
              Select an incident to inspect its timeline or post an update.
            </div>
          ) : (
            <div className="space-y-5">
              <div>
                <h2 className="text-lg font-bold text-white">{selected.title}</h2>
                <p className="text-xs text-slate-400">
                  Severity: {selected.severity} · Status: {selected.status} · Started{" "}
                  {new Date(selected.started_at).toLocaleString()}
                </p>
              </div>

              <div className="space-y-3 border-l-2 border-slate-800 pl-4">
                {selected.updates.map((u) => (
                  <div key={u.id} className="space-y-1">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-semibold uppercase text-slate-200">
                        {u.status}
                      </span>
                      <span className="text-slate-500">
                        {new Date(u.created_at).toLocaleString()}
                      </span>
                      {u.created_by && (
                        <span className="text-slate-400">by {u.created_by}</span>
                      )}
                    </div>
                    <p className="text-sm text-slate-200">{u.message}</p>
                  </div>
                ))}
              </div>

              <form
                onSubmit={handlePostUpdate}
                className="space-y-3 border-t border-slate-800 pt-4"
              >
                <div className="flex gap-2">
                  <select
                    value={updateStatus}
                    onChange={(e) => setUpdateStatus(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                  >
                    <option value="investigating">Investigating</option>
                    <option value="identified">Identified</option>
                    <option value="monitoring">Monitoring</option>
                    <option value="resolved">Resolved</option>
                  </select>
                  <input
                    type="text"
                    required
                    value={updateMsg}
                    onChange={(e) => setUpdateMsg(e.target.value)}
                    placeholder="Post timeline update..."
                    className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                  />
                  <button
                    type="submit"
                    className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    Post
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

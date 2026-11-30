import { AlertTriangle, CheckCircle2, Pencil, Siren } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import {
  type IncidentDetail,
  type IncidentItem,
  type MonitorItem,
  api,
} from "../lib/api";
import { formatDuration, relativeTime } from "../lib/time";

type Tone = "up" | "warn" | "down" | "info" | "muted";
type Filter = "open" | "resolved" | "all";

const SEVERITY_TONE: Record<string, Tone> = {
  critical: "down",
  major: "warn",
  minor: "info",
};

const STATUS_TONE: Record<string, Tone> = {
  investigating: "down",
  acknowledged: "warn",
  identified: "warn",
  monitoring: "info",
  resolved: "up",
};

const UPDATE_STATUSES = [
  "investigating",
  "acknowledged",
  "identified",
  "monitoring",
  "resolved",
] as const;

function toneStyle(tone: Tone) {
  if (tone === "muted") {
    return { color: "var(--p-muted)", backgroundColor: "var(--p-hover)", borderColor: "var(--p-line)" };
  }
  return {
    color: `var(--st-${tone})`,
    backgroundColor: `var(--st-${tone}-bg)`,
    borderColor: `var(--st-${tone}-line)`,
  };
}

function Pill({ tone, children }: { tone: Tone; children: string }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[4px] border px-2 py-[3px] text-[13px] font-medium capitalize leading-none"
      style={toneStyle(tone)}
    >
      <span
        aria-hidden="true"
        className="h-1.5 w-1.5 rounded-full"
        style={{ backgroundColor: "currentColor" }}
      />
      {children}
    </span>
  );
}

function fullDate(iso: string) {
  return new Date(iso).toLocaleString();
}

function ErrorLine({ children }: { children: string }) {
  return (
    <p role="alert" className="text-[14px]" style={{ color: "var(--st-down)" }}>
      {children}
    </p>
  );
}

function errText(err: unknown, fallback: string) {
  return err instanceof Error ? err.message : fallback;
}

export function IncidentsPage({ liveTick }: { liveTick: number }) {
  const [incidents, setIncidents] = useState<IncidentItem[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [monitors, setMonitors] = useState<MonitorItem[]>([]);
  const [filter, setFilter] = useState<Filter>("open");
  const [selected, setSelected] = useState<IncidentDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [showNew, setShowNew] = useState(false);
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState("major");
  const [message, setMessage] = useState("");
  const [incMonitor, setIncMonitor] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [updateStatus, setUpdateStatus] = useState("identified");
  const [updateMsg, setUpdateMsg] = useState("");
  const [posting, setPosting] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editSeverity, setEditSeverity] = useState("major");
  const [editError, setEditError] = useState<string | null>(null);

  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolveMsg, setResolveMsg] = useState("");
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);

  const detailRef = useRef<HTMLElement>(null);
  const selectedId = selected?.id;

  const load = () => {
    api<IncidentItem[]>("/api/v1/incidents")
      .then((rows) => {
        setIncidents(rows);
        setListError(null);
      })
      .catch((err) => {
        setIncidents((prev) => prev ?? []);
        setListError(errText(err, "Could not load incidents"));
      });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload on live ticks
  useEffect(() => {
    load();
    if (selectedId) {
      api<IncidentDetail>(`/api/v1/incidents/${selectedId}`)
        .then(setSelected)
        .catch(() => {});
    }
  }, [liveTick]);

  useEffect(() => {
    api<MonitorItem[]>("/api/v1/monitors").then(setMonitors).catch(() => {});
  }, []);

  const monitorNames = useMemo(
    () => new Map(monitors.map((m) => [m.id, m.name])),
    [monitors],
  );

  const counts = useMemo(() => {
    const list = incidents ?? [];
    const open = list.filter((i) => !i.resolved_at).length;
    return { open, resolved: list.length - open, all: list.length };
  }, [incidents]);

  const visible = useMemo(() => {
    const list = incidents ?? [];
    if (filter === "open") return list.filter((i) => !i.resolved_at);
    if (filter === "resolved") return list.filter((i) => i.resolved_at);
    return list;
  }, [incidents, filter]);

  const openDetail = async (id: string, reveal = false) => {
    try {
      const d = await api<IncidentDetail>(`/api/v1/incidents/${id}`);
      setSelected(d);
      setDetailError(null);
      setEditing(false);
      setEditError(null);
      setUpdateError(null);
      setEditTitle(d.title);
      setEditSeverity(d.severity);
      if (reveal && window.matchMedia("(max-width: 1023px)").matches) {
        requestAnimationFrame(() => detailRef.current?.scrollIntoView({ block: "start" }));
      }
    } catch (err) {
      setDetailError(errText(err, "Could not load the incident"));
    }
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setEditError(null);
    try {
      await api(`/api/v1/incidents/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify({ title: editTitle, severity: editSeverity }),
      });
      setEditing(false);
      await openDetail(selected.id);
      load();
    } catch (err) {
      setEditError(errText(err, "Could not save the incident"));
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    setCreating(true);
    try {
      const created = await api<IncidentDetail>("/api/v1/incidents", {
        method: "POST",
        body: JSON.stringify({
          title,
          severity,
          status: "investigating",
          message,
          monitor_id: incMonitor || null,
        }),
      });
      setShowNew(false);
      setTitle("");
      setMessage("");
      setIncMonitor("");
      setSelected(created);
      setEditTitle(created.title);
      setEditSeverity(created.severity);
      setFilter((f) => (f === "resolved" ? "open" : f));
      load();
    } catch (err) {
      setCreateError(errText(err, "Could not declare the incident"));
    } finally {
      setCreating(false);
    }
  };

  const postUpdate = async (status: string, msg: string) => {
    if (!selected) return;
    await api(`/api/v1/incidents/${selected.id}/updates`, {
      method: "POST",
      body: JSON.stringify({ status, message: msg }),
    });
    await openDetail(selected.id);
    load();
  };

  const handlePostUpdate = async (e: FormEvent) => {
    e.preventDefault();
    setUpdateError(null);
    setPosting(true);
    try {
      await postUpdate(updateStatus, updateMsg);
      setUpdateMsg("");
    } catch (err) {
      setUpdateError(errText(err, "Could not post the update"));
    } finally {
      setPosting(false);
    }
  };

  const handleResolve = async (e: FormEvent) => {
    e.preventDefault();
    setResolveError(null);
    setResolving(true);
    try {
      await postUpdate("resolved", resolveMsg);
      setResolveOpen(false);
      setResolveMsg("");
    } catch (err) {
      setResolveError(errText(err, "Could not resolve the incident"));
    } finally {
      setResolving(false);
    }
  };

  const now = Date.now();
  const filters: Array<{ id: Filter; label: string; count: number }> = [
    { id: "open", label: "Open", count: counts.open },
    { id: "resolved", label: "Resolved", count: counts.resolved },
    { id: "all", label: "All", count: counts.all },
  ];

  return (
    <div className="pg-enter space-y-6">
      <PageHeader
        title="Incidents"
        description="Opened automatically when a multi-region quorum fails or AlertManager fires. Declare one by hand to post updates on your status pages."
        actions={
          <button
            type="button"
            onClick={() => {
              setCreateError(null);
              setShowNew(true);
            }}
            className="pg-btn pg-btn--primary"
          >
            <span>Declare incident</span>
            <ArrowGlyph />
          </button>
        }
      />

      <Dialog
        open={showNew}
        onClose={() => setShowNew(false)}
        title="Declare incident"
        description="It starts as investigating. Post more updates from its timeline as you learn more."
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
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
          {monitors.length > 0 && (
            <div>
              <label htmlFor="inc-monitor" className="pg-label">
                Affected monitor
              </label>
              <select
                id="inc-monitor"
                value={incMonitor}
                onChange={(e) => setIncMonitor(e.target.value)}
                aria-describedby="inc-monitor-hint"
                className="pg-select"
              >
                <option value="">None, workspace wide</option>
                {monitors.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <p id="inc-monitor-hint" className="mt-1.5 text-[13px]" style={{ color: "var(--p-muted)" }}>
                Subscribers of status pages that show this monitor get the update. With none, every
                status page in the workspace is notified.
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
          {createError && <ErrorLine>{createError}</ErrorLine>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={() => setShowNew(false)}
              className="pg-btn pg-btn--secondary"
            >
              Cancel
            </button>
            <button type="submit" disabled={creating} className="pg-btn pg-btn--primary">
              {creating ? "Declaring..." : "Declare incident"}
            </button>
          </div>
        </form>
      </Dialog>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="pg-segmented" role="group" aria-label="Filter incidents by status">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              className="pg-segmented__item"
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
              <span className="ml-1.5 font-mono tabular-nums" style={{ color: "var(--p-muted)" }}>
                {incidents ? f.count : ""}
              </span>
            </button>
          ))}
        </div>
        {listError && <ErrorLine>{listError}</ErrorLine>}
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        {/* Incident list */}
        <section aria-label="Incident list" className="pg-panel overflow-hidden">
          {incidents === null ? (
            <ul aria-busy="true" aria-label="Loading incidents">
              {[0, 1, 2].map((i) => (
                <li
                  key={i}
                  className="space-y-2.5 border-b px-5 py-4 last:border-b-0"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <div className="pg-skeleton h-4 w-3/4" />
                  <div className="pg-skeleton h-3.5 w-1/2" />
                </li>
              ))}
            </ul>
          ) : visible.length === 0 ? (
            <div className="p-4">
              {counts.all === 0 ? (
                <EmptyState icon={CheckCircle2} title="No incidents">
                  Uptime opens one automatically when a monitor goes down.
                </EmptyState>
              ) : (
                <EmptyState
                  icon={filter === "open" ? CheckCircle2 : AlertTriangle}
                  title={filter === "open" ? "No open incidents" : "No resolved incidents"}
                >
                  {filter === "open"
                    ? "Everything is running. Uptime opens an incident automatically when a monitor goes down."
                    : "Resolved incidents appear here with their full timeline."}
                </EmptyState>
              )}
            </div>
          ) : (
            <ul className="divide-y" style={{ borderColor: "var(--p-line)" }}>
              {visible.map((inc) => {
                const isSelected = selected?.id === inc.id;
                const monitorName = inc.monitor_id ? monitorNames.get(inc.monitor_id) : null;
                const end = inc.resolved_at ? new Date(inc.resolved_at).getTime() : now;
                const duration = formatDuration(end - new Date(inc.started_at).getTime());
                return (
                  <li key={inc.id} style={{ borderColor: "var(--p-line)" }}>
                    <button
                      type="button"
                      onClick={() => openDetail(inc.id, true)}
                      aria-current={isSelected ? "true" : undefined}
                      className="pg-row-link relative w-full flex-col gap-2 px-5 py-4 text-left"
                      style={{
                        backgroundColor: isSelected ? "var(--p-active)" : undefined,
                        boxShadow: isSelected ? "inset 3px 0 0 var(--p-accent)" : undefined,
                      }}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <span className="min-w-0 text-[15px] font-medium leading-snug">
                          {inc.title}
                        </span>
                        <Pill tone={STATUS_TONE[inc.status] ?? "muted"}>{inc.status}</Pill>
                      </div>
                      <div
                        className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px]"
                        style={{ color: "var(--p-muted)" }}
                      >
                        <Pill tone={SEVERITY_TONE[inc.severity] ?? "muted"}>{inc.severity}</Pill>
                        {monitorName && <span className="truncate">{monitorName}</span>}
                        <span title={fullDate(inc.started_at)}>
                          Started {relativeTime(inc.started_at)}
                        </span>
                        <span>
                          {inc.resolved_at ? "Lasted " : "Open for "}
                          <span className="font-mono tabular-nums">{duration}</span>
                        </span>
                      </div>
                      {inc.cause && (
                        <p
                          className="line-clamp-1 text-[13px]"
                          style={{ color: "var(--p-muted)" }}
                        >
                          {inc.cause}
                        </p>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Timeline detail */}
        <section
          ref={detailRef}
          aria-label="Incident timeline"
          className={`pg-panel scroll-mt-4 p-5 sm:p-6 ${selected || detailError ? "" : "hidden lg:block"}`}
        >
          {detailError && (
            <div className="mb-4">
              <ErrorLine>{detailError}</ErrorLine>
            </div>
          )}
          {!selected ? (
            <EmptyState icon={Siren} title="No incident selected">
              Pick an incident to read its timeline, post an update or resolve it.
            </EmptyState>
          ) : (
            <div className="space-y-6">
              {editing ? (
                <form onSubmit={handleSaveEdit} className="space-y-4">
                  <h2 className="pg-section-title">Edit incident</h2>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_180px]">
                    <div>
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
                  {editError && <ErrorLine>{editError}</ErrorLine>}
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditing(false)}
                      className="pg-btn pg-btn--secondary pg-btn--compact"
                    >
                      Cancel
                    </button>
                    <button type="submit" className="pg-btn pg-btn--primary pg-btn--compact">
                      Save changes
                    </button>
                  </div>
                </form>
              ) : (
                <header className="space-y-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <h2 className="min-w-0 text-[20px] font-medium leading-snug tracking-[-0.02em]">
                      {selected.title}
                    </h2>
                    <div className="flex shrink-0 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setEditTitle(selected.title);
                          setEditSeverity(selected.severity);
                          setEditError(null);
                          setEditing(true);
                        }}
                        className="pg-btn pg-btn--secondary pg-btn--compact"
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                      {!selected.resolved_at && (
                        <button
                          type="button"
                          onClick={() => {
                            setResolveError(null);
                            setResolveMsg("This incident has been resolved.");
                            setResolveOpen(true);
                          }}
                          className="pg-btn pg-btn--secondary pg-btn--compact"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Resolve</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <dl
                    className="grid grid-cols-2 gap-x-6 gap-y-3 text-[13px] sm:grid-cols-4"
                    style={{ color: "var(--p-muted)" }}
                  >
                    <div>
                      <dt>Status</dt>
                      <dd className="mt-1">
                        <Pill tone={STATUS_TONE[selected.status] ?? "muted"}>{selected.status}</Pill>
                      </dd>
                    </div>
                    <div>
                      <dt>Severity</dt>
                      <dd className="mt-1">
                        <Pill tone={SEVERITY_TONE[selected.severity] ?? "muted"}>
                          {selected.severity}
                        </Pill>
                      </dd>
                    </div>
                    <div>
                      <dt>Started</dt>
                      <dd
                        className="mt-1 text-[14px]"
                        style={{ color: "var(--p-ink)" }}
                        title={fullDate(selected.started_at)}
                      >
                        {relativeTime(selected.started_at)}
                      </dd>
                    </div>
                    <div>
                      <dt>{selected.resolved_at ? "Lasted" : "Open for"}</dt>
                      <dd
                        className="mt-1 font-mono text-[14px] tabular-nums"
                        style={{ color: "var(--p-ink)" }}
                      >
                        {formatDuration(
                          (selected.resolved_at ? new Date(selected.resolved_at).getTime() : now) -
                            new Date(selected.started_at).getTime(),
                        )}
                      </dd>
                    </div>
                  </dl>
                  {(selected.monitor_id || selected.auto_created) && (
                    <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
                      {selected.auto_created ? "Opened automatically" : "Declared manually"}
                      {selected.monitor_id && (
                        <>
                          {" for "}
                          <Link to={`/monitors/${selected.monitor_id}`} className="pg-link">
                            {monitorNames.get(selected.monitor_id) ?? "the monitor"}
                          </Link>
                        </>
                      )}
                      {selected.cause ? `: ${selected.cause}` : "."}
                    </p>
                  )}
                </header>
              )}

              <div className="border-t pt-5" style={{ borderColor: "var(--p-line)" }}>
                <h3 className="pg-section-title mb-4">Timeline</h3>
                {selected.updates.length === 0 ? (
                  <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
                    No updates posted yet.
                  </p>
                ) : (
                  <ol className="relative space-y-5">
                    {[...selected.updates].reverse().map((u, idx, arr) => (
                      <li key={u.id} className="relative pl-6">
                        {idx < arr.length - 1 && (
                          <span
                            aria-hidden="true"
                            className="absolute bottom-[-20px] left-[4px] top-[14px] w-px"
                            style={{ backgroundColor: "var(--p-line-strong)" }}
                          />
                        )}
                        <span
                          aria-hidden="true"
                          className="absolute left-0 top-[5px] h-[9px] w-[9px] rounded-full border-2"
                          style={{
                            borderColor: toneStyle(STATUS_TONE[u.status] ?? "muted").color,
                            backgroundColor: idx === 0 ? toneStyle(STATUS_TONE[u.status] ?? "muted").color : "var(--p-surface)",
                          }}
                        />
                        <div
                          className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]"
                          style={{ color: "var(--p-muted)" }}
                        >
                          <span className="font-medium capitalize" style={{ color: "var(--p-ink)" }}>
                            {u.status}
                          </span>
                          <span title={fullDate(u.created_at)}>{relativeTime(u.created_at)}</span>
                          {u.created_by && <span>by {u.created_by}</span>}
                        </div>
                        <p className="mt-1 text-[15px] leading-[1.55]">{u.message}</p>
                      </li>
                    ))}
                  </ol>
                )}
              </div>

              <form
                onSubmit={handlePostUpdate}
                className="space-y-3 border-t pt-5"
                style={{ borderColor: "var(--p-line)" }}
              >
                <h3 className="pg-section-title">Post an update</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[180px_1fr]">
                  <div>
                    <label htmlFor="upd-status" className="pg-label">
                      New status
                    </label>
                    <select
                      id="upd-status"
                      value={updateStatus}
                      onChange={(e) => setUpdateStatus(e.target.value)}
                      className="pg-select"
                    >
                      {UPDATE_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {s.charAt(0).toUpperCase() + s.slice(1)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="upd-msg" className="pg-label">
                      Message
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
                </div>
                {updateError && <ErrorLine>{updateError}</ErrorLine>}
                <div className="flex justify-end">
                  <button type="submit" disabled={posting} className="pg-btn pg-btn--primary">
                    {posting ? "Posting..." : "Post update"}
                  </button>
                </div>
              </form>
            </div>
          )}
        </section>
      </div>

      <Dialog
        open={resolveOpen}
        onClose={() => setResolveOpen(false)}
        title="Resolve incident"
        description="Posts a final resolved update and closes the incident on every status page."
      >
        <form onSubmit={handleResolve} className="space-y-4">
          <div>
            <label htmlFor="resolve-msg" className="pg-label">
              Resolution message
            </label>
            <textarea
              id="resolve-msg"
              required
              rows={3}
              value={resolveMsg}
              onChange={(e) => setResolveMsg(e.target.value)}
              className="pg-textarea"
            />
          </div>
          {resolveError && <ErrorLine>{resolveError}</ErrorLine>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={() => setResolveOpen(false)}
              className="pg-btn pg-btn--secondary"
            >
              Cancel
            </button>
            <button type="submit" disabled={resolving} className="pg-btn pg-btn--primary">
              {resolving ? "Resolving..." : "Resolve incident"}
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

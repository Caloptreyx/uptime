import { ArrowLeft, CheckCircle2, Hand, Pencil, RotateCw, Siren } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { StatusGlyph, type UiState } from "../components/StatusBadge";
import { type IncidentDetail, type IncidentItem, api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { useMonitorData } from "../lib/monitor-data";
import { formatDuration, relativeTime } from "../lib/time";
import "../styles/ops.css";

type Filter = "open" | "resolved" | "all";

/** Severity drawn with the state shapes: critical a diamond, major a triangle, minor a ring. */
const SEVERITY_STATE: Record<string, UiState> = {
  critical: "down",
  major: "degraded",
  minor: "maintenance",
};

const STATUS_STATE: Record<string, UiState> = {
  investigating: "down",
  acknowledged: "degraded",
  identified: "degraded",
  monitoring: "maintenance",
  resolved: "up",
};

const UPDATE_STATUSES = [
  "investigating",
  "acknowledged",
  "identified",
  "monitoring",
  "resolved",
] as const;

const WIDE = "(min-width: 1024px)";

function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A glyph and a word, inline. */
function Mark({ state, label }: { state: UiState; label: string }) {
  return (
    <span className="pg-state" data-state={state}>
      <StatusGlyph state={state} size={9} />
      {label}
    </span>
  );
}

/** A glyph and a word in a box, for the detail header. */
function Badge({ state, label }: { state: UiState; label: string }) {
  return (
    <span className="pg-badge" data-state={state}>
      <StatusGlyph state={state} size={9} />
      {label}
    </span>
  );
}

function statusState(s: string): UiState {
  return STATUS_STATE[s] ?? "pending";
}

function ErrorLine({ children }: { children: string }) {
  return (
    <p role="alert" className="text-[13.5px]" style={{ color: "var(--st-down)" }}>
      {children}
    </p>
  );
}

function errText(err: unknown, fallback: string) {
  return err instanceof Error ? err.message : fallback;
}

function elapsed(inc: IncidentItem, now: number) {
  const end = inc.resolved_at ? new Date(inc.resolved_at).getTime() : now;
  return formatDuration(end - new Date(inc.started_at).getTime());
}

function ListSkeleton() {
  return (
    <ul aria-busy="true" aria-label="Loading incidents">
      {[0, 1, 2, 3].map((i) => (
        <li
          key={i}
          className="grid gap-2 border-b px-3.5 py-3 last:border-b-0"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div className="flex justify-between gap-6">
            <div className="pg-skeleton h-4 w-3/5" />
            <div className="pg-skeleton h-3.5 w-10" />
          </div>
          <div className="pg-skeleton h-3 w-4/5" />
        </li>
      ))}
    </ul>
  );
}

function DetailSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading incident" className="space-y-4 p-4 sm:p-5">
      <div className="flex gap-2">
        <div className="pg-skeleton h-[22px] w-20" />
        <div className="pg-skeleton h-[22px] w-28" />
      </div>
      <div className="pg-skeleton h-6 w-2/3" />
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="space-y-1.5">
            <div className="pg-skeleton h-3 w-16" />
            <div className="pg-skeleton h-4 w-24" />
          </div>
        ))}
      </div>
      <div className="pg-skeleton h-16 w-full" />
      <div className="space-y-3 pt-2">
        <div className="pg-skeleton h-3.5 w-1/3" />
        <div className="pg-skeleton h-3.5 w-3/4" />
        <div className="pg-skeleton h-3.5 w-1/2" />
      </div>
    </div>
  );
}

type QuickStatus = "acknowledged" | "resolved";

const QUICK: Record<
  QuickStatus,
  { title: string; description: string; label: string; busy: string; message: string; fail: string }
> = {
  acknowledged: {
    title: "Acknowledge incident",
    description: "Posts an acknowledged update so subscribers know someone is on it.",
    label: "Acknowledge",
    busy: "Acknowledging...",
    message: "We are aware of the problem and are looking into it.",
    fail: "Could not acknowledge the incident",
  },
  resolved: {
    title: "Resolve incident",
    description: "Posts a final resolved update and closes the incident on every status page.",
    label: "Resolve incident",
    busy: "Resolving...",
    message: "This incident has been resolved.",
    fail: "Could not resolve the incident",
  },
};

export function IncidentsPage({ liveTick }: { liveTick: number }) {
  const { monitors: monitorList } = useMonitorData();
  const monitors = monitorList ?? [];
  const [incidents, setIncidents] = useState<IncidentItem[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("open");
  const [selected, setSelected] = useState<IncidentDetail | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<{ id: string; text: string } | null>(null);
  /** Below 1024px the list and the timeline are two views; this one shows the timeline. */
  const [narrowDetail, setNarrowDetail] = useState(false);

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

  const [quick, setQuick] = useState<QuickStatus | null>(null);
  const [quickMsg, setQuickMsg] = useState("");
  const [quickError, setQuickError] = useState<string | null>(null);
  const [quickBusy, setQuickBusy] = useState(false);

  const detailRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const selectedId = selected?.id;

  const load = useCallback(() => {
    api<IncidentItem[]>("/api/v1/incidents")
      .then((rows) => {
        setIncidents(rows);
        setListError(null);
      })
      .catch((err) => {
        setIncidents((prev) => prev ?? []);
        setListError(errText(err, "Could not load incidents"));
      });
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload on live ticks
  useEffect(() => {
    load();
    if (selectedId) {
      api<IncidentDetail>(`/api/v1/incidents/${selectedId}`)
        .then(setSelected)
        .catch(() => {});
    }
  }, [liveTick]);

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

  const openDetail = useCallback(async (id: string) => {
    setLoadingId(id);
    try {
      const d = await api<IncidentDetail>(`/api/v1/incidents/${id}`);
      setSelected(d);
      setDetailError(null);
      setEditing(false);
      setEditError(null);
      setUpdateError(null);
      setEditTitle(d.title);
      setEditSeverity(d.severity);
    } catch (err) {
      setDetailError({ id, text: errText(err, "Could not load the incident") });
    } finally {
      setLoadingId((cur) => (cur === id ? null : cur));
    }
  }, []);

  // On wide screens the timeline pane is never blank: open the first incident in the list.
  useEffect(() => {
    if (selectedId || loadingId || detailError || visible.length === 0) return;
    if (!window.matchMedia(WIDE).matches) return;
    void openDetail(visible[0].id);
  }, [visible, selectedId, loadingId, detailError, openDetail]);

  const pickIncident = (id: string) => {
    void openDetail(id);
    if (!window.matchMedia(WIDE).matches) {
      setNarrowDetail(true);
      requestAnimationFrame(() => {
        detailRef.current?.scrollIntoView({ block: "start" });
        headingRef.current?.focus({ preventScroll: true });
      });
    }
  };

  const backToList = () => {
    const id = selectedId;
    setNarrowDetail(false);
    requestAnimationFrame(() => {
      if (id) document.getElementById(`inc-row-${id}`)?.focus();
    });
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
      setDetailError(null);
      setEditing(false);
      setEditTitle(created.title);
      setEditSeverity(created.severity);
      setFilter((f) => (f === "resolved" ? "open" : f));
      if (!window.matchMedia(WIDE).matches) setNarrowDetail(true);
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

  const openQuick = (kind: QuickStatus) => {
    setQuickError(null);
    setQuickMsg(QUICK[kind].message);
    setQuick(kind);
  };

  const handleQuick = async (e: FormEvent) => {
    e.preventDefault();
    if (!quick) return;
    setQuickError(null);
    setQuickBusy(true);
    try {
      await postUpdate(quick, quickMsg);
      setQuick(null);
      setQuickMsg("");
    } catch (err) {
      setQuickError(errText(err, QUICK[quick].fail));
    } finally {
      setQuickBusy(false);
    }
  };

  const now = Date.now();
  const filters: Array<{ id: Filter; label: string; count: number }> = [
    { id: "open", label: "Open", count: counts.open },
    { id: "resolved", label: "Resolved", count: counts.resolved },
    { id: "all", label: "All", count: counts.all },
  ];

  const openNew = () => {
    setCreateError(null);
    setShowNew(true);
  };

  const nothingYet = incidents !== null && counts.all === 0 && !listError;
  const detailBusy = loadingId !== null && loadingId !== selectedId;

  return (
    <div className="pg-enter space-y-5">
      <PageHeader
        title="Incidents"
        description="Opened automatically when a multi-region quorum fails or AlertManager fires. Declare one by hand to post updates on your status pages."
        actions={
          nothingYet ? undefined : (
            <button type="button" onClick={openNew} className="pg-btn pg-btn--primary">
              <span>Declare incident</span>
              <ArrowGlyph />
            </button>
          )
        }
      />

      {incidents !== null && counts.all === 0 ? (
        <section aria-label="Incident list" className="pg-panel">
          {listError ? (
            <div className="pg-empty">
              <ErrorLine>{listError}</ErrorLine>
              <button type="button" onClick={load} className="pg-btn pg-btn--secondary">
                <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry</span>
              </button>
            </div>
          ) : (
            <EmptyState
              icon={CheckCircle2}
              title="No incidents"
              action={
                <button type="button" onClick={openNew} className="pg-btn pg-btn--primary">
                  <span>Declare incident</span>
                  <ArrowGlyph />
                </button>
              }
            >
              Uptime opens one automatically when a monitor goes down. Declare one by hand to tell
              status page visitors about a problem it cannot see.
            </EmptyState>
          )}
        </section>
      ) : (
        <div className="ops-split">
          {/* Incident list */}
          <section
            aria-label="Incident list"
            className={`ops-split__list pg-panel overflow-hidden ${narrowDetail ? "hidden lg:block" : ""}`}
          >
            <div className="pg-panel__head">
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
                    <span className="pg-num" style={{ color: "var(--p-muted)" }}>
                      {incidents ? f.count : ""}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {listError && (
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2.5"
                style={{ borderColor: "var(--p-line)" }}
              >
                <ErrorLine>{listError}</ErrorLine>
                <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
                  <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Retry</span>
                </button>
              </div>
            )}

            {incidents === null ? (
              <ListSkeleton />
            ) : visible.length === 0 ? (
              <EmptyState
                icon={filter === "open" ? CheckCircle2 : Siren}
                title={filter === "open" ? "No open incidents" : "No resolved incidents"}
                action={
                  <button
                    type="button"
                    onClick={() => setFilter("all")}
                    className="pg-btn pg-btn--secondary pg-btn--compact"
                  >
                    Show all incidents
                  </button>
                }
              >
                {filter === "open"
                  ? "Everything is running. Uptime opens an incident automatically when a monitor goes down."
                  : "Resolved incidents appear here with their full timeline."}
              </EmptyState>
            ) : (
              <ul>
                {visible.map((inc) => {
                  const isSelected = selectedId === inc.id;
                  const monitorName = inc.monitor_id ? monitorNames.get(inc.monitor_id) : null;
                  return (
                    <li key={inc.id}>
                      <button
                        id={`inc-row-${inc.id}`}
                        type="button"
                        onClick={() => pickIncident(inc.id)}
                        aria-current={isSelected ? "true" : undefined}
                        className="ops-inc-row"
                      >
                        <span className="flex items-baseline justify-between gap-3">
                          <span className="min-w-0 text-[14px] font-medium leading-snug">
                            {inc.title}
                          </span>
                          <span
                            className="pg-num shrink-0 text-[12.5px]"
                            style={{ color: "var(--p-muted)" }}
                            title={inc.resolved_at ? "Lasted" : "Open for"}
                          >
                            {elapsed(inc, now)}
                          </span>
                        </span>
                        <span className="flex items-start justify-between gap-3">
                          <span className="ops-meta">
                            <Mark
                              state={SEVERITY_STATE[inc.severity] ?? "pending"}
                              label={capitalize(inc.severity)}
                            />
                            {monitorName && <span className="truncate">{monitorName}</span>}
                            <span title={formatDateTime(inc.started_at)}>
                              Started {relativeTime(inc.started_at)}
                            </span>
                          </span>
                          <span className="ops-meta shrink-0">
                            <Mark state={statusState(inc.status)} label={capitalize(inc.status)} />
                          </span>
                        </span>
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
            className={`pg-panel scroll-mt-20 overflow-hidden ${narrowDetail ? "" : "hidden lg:block"}`}
          >
            <div className="pg-panel__head lg:hidden">
              <button type="button" onClick={backToList} className="pg-btn pg-btn--secondary pg-btn--compact">
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>All incidents</span>
              </button>
            </div>

            {detailError && (
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-5"
                style={{ borderColor: "var(--p-line)" }}
              >
                <ErrorLine>{detailError.text}</ErrorLine>
                <button
                  type="button"
                  onClick={() => openDetail(detailError.id)}
                  className="pg-btn pg-btn--secondary pg-btn--compact"
                >
                  <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Retry</span>
                </button>
              </div>
            )}

            {detailBusy || (!selected && incidents === null) ? (
              <DetailSkeleton />
            ) : !selected ? (
              <EmptyState icon={Siren} title="No incident selected">
                Pick an incident to read its timeline, post an update or resolve it.
              </EmptyState>
            ) : (
              <div>
                {editing ? (
                  <form onSubmit={handleSaveEdit} className="space-y-4 p-4 sm:p-5">
                    <h2 className="pg-section-title" ref={headingRef} tabIndex={-1}>
                      Edit incident
                    </h2>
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
                  <header>
                    <div className="space-y-3 px-4 pb-4 pt-4 sm:px-5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            state={SEVERITY_STATE[selected.severity] ?? "pending"}
                            label={capitalize(selected.severity)}
                          />
                          <Badge
                            state={statusState(selected.status)}
                            label={capitalize(selected.status)}
                          />
                          <span className="text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                            {selected.auto_created ? "Opened automatically" : "Declared manually"}
                            {selected.created_by ? ` by ${selected.created_by}` : ""}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {!selected.resolved_at && !selected.acknowledged_at && (
                            <button
                              type="button"
                              onClick={() => openQuick("acknowledged")}
                              className="pg-btn pg-btn--secondary pg-btn--compact"
                            >
                              <Hand className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Acknowledge</span>
                            </button>
                          )}
                          {!selected.resolved_at && (
                            <button
                              type="button"
                              onClick={() => openQuick("resolved")}
                              className="pg-btn pg-btn--secondary pg-btn--compact"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Resolve</span>
                            </button>
                          )}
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
                        </div>
                      </div>
                      <h2
                        ref={headingRef}
                        tabIndex={-1}
                        className="text-[20px] font-medium leading-snug tracking-[-0.02em] outline-none"
                      >
                        {selected.title}
                      </h2>
                    </div>

                    <dl className="ops-facts">
                      <div>
                        <dt>Affected monitor</dt>
                        <dd>
                          {selected.monitor_id ? (
                            <Link to={`/monitors/${selected.monitor_id}`} className="pg-link">
                              {monitorNames.get(selected.monitor_id) ?? "Open monitor"}
                            </Link>
                          ) : (
                            <span style={{ color: "var(--p-muted)" }}>Workspace wide</span>
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Started</dt>
                        <dd title={relativeTime(selected.started_at)}>
                          <span className="tabular-nums">{formatDateTime(selected.started_at)}</span>
                        </dd>
                      </div>
                      <div>
                        <dt>{selected.resolved_at ? "Lasted" : "Open for"}</dt>
                        <dd className="pg-num">{elapsed(selected, now)}</dd>
                      </div>
                      <div>
                        <dt>{selected.resolved_at ? "Resolved" : "Acknowledged"}</dt>
                        <dd>
                          {selected.resolved_at ? (
                            <span className="tabular-nums" title={relativeTime(selected.resolved_at)}>
                              {formatDateTime(selected.resolved_at)}
                            </span>
                          ) : selected.acknowledged_at ? (
                            <span className="tabular-nums" title={relativeTime(selected.acknowledged_at)}>
                              {formatDateTime(selected.acknowledged_at)}
                            </span>
                          ) : (
                            <span style={{ color: "var(--st-warn)" }}>Not yet</span>
                          )}
                        </dd>
                      </div>
                    </dl>

                    <div className="space-y-1.5 px-4 py-4 sm:px-5">
                      <h3 className="text-[12px]" style={{ color: "var(--p-muted)" }}>
                        Cause
                      </h3>
                      {selected.cause ? (
                        <p className="whitespace-pre-wrap text-[14px] leading-[1.55] [overflow-wrap:anywhere]">
                          {selected.cause}
                        </p>
                      ) : (
                        <p className="text-[13.5px]" style={{ color: "var(--p-muted)" }}>
                          No cause recorded. The updates below say what is known.
                        </p>
                      )}
                    </div>
                  </header>
                )}

                <div className="border-t" style={{ borderColor: "var(--p-line)" }}>
                  <div className="flex items-baseline justify-between gap-3 px-4 pt-4 sm:px-5">
                    <h3 className="pg-section-title">Updates</h3>
                    <span className="pg-num text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                      {selected.updates.length}
                    </span>
                  </div>
                  <div className="px-4 pb-5 pt-3 sm:px-5">
                    {selected.updates.length === 0 ? (
                      <p className="text-[13.5px]" style={{ color: "var(--p-muted)" }}>
                        No updates posted yet.
                      </p>
                    ) : (
                      <ol className="ops-timeline">
                        {[...selected.updates].reverse().map((u) => {
                          const st = statusState(u.status);
                          return (
                            <li key={u.id}>
                              <span className="ops-timeline__mark" aria-hidden="true">
                                <StatusGlyph state={st} size={10} />
                              </span>
                              <div className="min-w-0">
                                <div className="ops-meta">
                                  <span className="pg-state" data-state={st}>
                                    {capitalize(u.status)}
                                  </span>
                                  <span className="pg-num" title={relativeTime(u.created_at)}>
                                    {formatDateTime(u.created_at)}
                                  </span>
                                  {u.created_by && <span>by {u.created_by}</span>}
                                </div>
                                <p className="mt-1 whitespace-pre-wrap text-[14px] leading-[1.55] [overflow-wrap:anywhere]">
                                  {u.message}
                                </p>
                              </div>
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </div>
                </div>

                <form
                  onSubmit={handlePostUpdate}
                  className="ops-inset space-y-3 px-4 py-4 sm:px-5"
                >
                  <h3 className="pg-section-title">Post update</h3>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-[170px_minmax(0,1fr)]">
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
                            {capitalize(s)}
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
      )}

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
              <p id="inc-monitor-hint" className="pg-hint">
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

      <Dialog
        open={quick !== null}
        onClose={() => setQuick(null)}
        title={quick ? QUICK[quick].title : ""}
        description={quick ? QUICK[quick].description : undefined}
      >
        <form onSubmit={handleQuick} className="space-y-4">
          <div>
            <label htmlFor="resolve-msg" className="pg-label">
              {quick === "resolved" ? "Resolution message" : "Update message"}
            </label>
            <textarea
              id="resolve-msg"
              required
              rows={3}
              value={quickMsg}
              onChange={(e) => setQuickMsg(e.target.value)}
              className="pg-textarea"
            />
          </div>
          {quickError && <ErrorLine>{quickError}</ErrorLine>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => setQuick(null)} className="pg-btn pg-btn--secondary">
              Cancel
            </button>
            <button type="submit" disabled={quickBusy} className="pg-btn pg-btn--primary">
              {quick && (quickBusy ? QUICK[quick].busy : QUICK[quick].label)}
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

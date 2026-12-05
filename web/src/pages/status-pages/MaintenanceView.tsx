import { CalendarClock, Check, Pencil, Plus, RotateCw, Square, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { ArrowGlyph } from "../../components/BrandMark";
import { Dialog } from "../../components/Dialog";
import { EmptyState } from "../../components/EmptyState";
import { PageHeader } from "../../components/PageHeader";
import { StatusGlyph } from "../../components/StatusBadge";
import {
  type MaintenanceItem,
  type MonitorItem,
  type StatusPageItem,
  api,
} from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { formatDuration, relativeTime } from "../../lib/time";
import {
  CheckboxRow,
  type ConfirmRequest,
  InlineError,
  Notice,
  errText,
  firstSentence,
} from "./fields";

type WindowState = "active" | "scheduled" | "finished";

const LOCAL_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const RANGE_ERR = "The end time must be after the start time.";

const STATE_RANK: Record<WindowState, number> = { active: 0, scheduled: 1, finished: 2 };

const GROUPS: Array<{ state: WindowState; title: string }> = [
  { state: "active", title: "In progress" },
  { state: "scheduled", title: "Upcoming" },
  { state: "finished", title: "Completed" },
];

function windowState(mw: MaintenanceItem, nowMs: number): WindowState {
  const startMs = new Date(mw.starts_at).getTime();
  const endMs = new Date(mw.ends_at).getTime();
  if (nowMs >= startMs && nowMs <= endMs) return "active";
  if (nowMs < startMs) return "scheduled";
  return "finished";
}

function toLocalDatetimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Glyph and word for a window's state: ring while it runs, dashed ring before, check after. */
function WindowStateText({ state, label }: { state: WindowState; label: string }) {
  if (state === "finished") {
    return (
      <span className="pg-state" style={{ color: "var(--p-muted)" }}>
        <Check aria-hidden="true" className="h-3 w-3" strokeWidth={2.5} />
        {label}
      </span>
    );
  }
  const ui = state === "active" ? "maintenance" : "pending";
  return (
    <span className="pg-state" data-state={ui} style={state === "scheduled" ? { color: "var(--p-ink)" } : undefined}>
      <StatusGlyph state={ui} />
      {label}
    </span>
  );
}

export function MaintenanceView({
  pages,
  monitors,
  maintenances,
  loaded,
  loadErr,
  reload,
  askConfirm,
}: {
  pages: StatusPageItem[];
  monitors: MonitorItem[];
  maintenances: MaintenanceItem[];
  loaded: boolean;
  loadErr: string | null;
  reload: () => void;
  askConfirm: (req: ConfirmRequest) => void;
}) {
  const [formOpen, setFormOpen] = useState(false);
  const [mwTitle, setMwTitle] = useState("");
  const [mwDesc, setMwDesc] = useState("");
  const [mwPageId, setMwPageId] = useState("");
  const [mwStart, setMwStart] = useState(() => toLocalDatetimeInput(new Date(Date.now() + 15 * 60 * 1000)));
  const [mwEnd, setMwEnd] = useState(() => toLocalDatetimeInput(new Date(Date.now() + 75 * 60 * 1000)));
  const [mwMonitors, setMwMonitors] = useState<string[]>([]);
  const [mwNotify, setMwNotify] = useState(true);
  const [mwErr, setMwErr] = useState<string | null>(null);
  const [mwSaving, setMwSaving] = useState(false);
  const [mwNotice, setMwNotice] = useState<string | null>(null);
  /** The window being edited; null while the form schedules a new one. */
  const [editing, setEditing] = useState<MaintenanceItem | null>(null);

  const monitorById = new Map(monitors.map((m) => [m.id, m]));
  const pageById = new Map(pages.map((p) => [p.id, p]));

  const openForm = () => {
    setMwErr(null);
    if (editing) {
      // Leaving edit mode: start the new-window form clean.
      setEditing(null);
      setMwTitle("");
      setMwDesc("");
      setMwPageId("");
      setMwMonitors([]);
      setMwNotify(true);
      setMwStart(toLocalDatetimeInput(new Date(Date.now() + 15 * 60 * 1000)));
      setMwEnd(toLocalDatetimeInput(new Date(Date.now() + 75 * 60 * 1000)));
      setFormOpen(true);
      return;
    }
    // A form left open for a while would default to a start in the past.
    if (new Date(mwStart).getTime() < Date.now()) {
      setMwStart(toLocalDatetimeInput(new Date(Date.now() + 15 * 60 * 1000)));
      setMwEnd(toLocalDatetimeInput(new Date(Date.now() + 75 * 60 * 1000)));
    }
    setFormOpen(true);
  };

  const openEdit = (mw: MaintenanceItem) => {
    setMwErr(null);
    setEditing(mw);
    setMwTitle(mw.title);
    setMwDesc(mw.description ?? "");
    setMwPageId(mw.status_page_id ?? "");
    setMwStart(toLocalDatetimeInput(new Date(mw.starts_at)));
    setMwEnd(toLocalDatetimeInput(new Date(mw.ends_at)));
    setMwMonitors(mw.monitor_ids);
    setMwNotify(mw.notify_subscribers);
    setFormOpen(true);
  };

  const toggleMwMonitor = (id: string) => {
    setMwMonitors((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleCreateMaintenance = async (e: FormEvent) => {
    e.preventDefault();
    setMwErr(null);
    setMwNotice(null);
    if (new Date(mwEnd).getTime() <= new Date(mwStart).getTime()) {
      setMwErr(RANGE_ERR);
      return;
    }
    setMwSaving(true);
    try {
      if (editing) {
        await api(`/api/v1/maintenance/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            title: mwTitle,
            description: mwDesc.trim(),
            starts_at: new Date(mwStart).toISOString(),
            ends_at: new Date(mwEnd).toISOString(),
            monitor_ids: mwMonitors,
            notify_subscribers: mwNotify,
          }),
        });
        setMwNotice(`Saved ${mwTitle}.`);
        setEditing(null);
        setMwTitle("");
        setMwDesc("");
        setMwPageId("");
        setMwMonitors([]);
        setMwNotify(true);
        setFormOpen(false);
        reload();
        return;
      }
      await api("/api/v1/maintenance", {
        method: "POST",
        body: JSON.stringify({
          title: mwTitle,
          description: mwDesc.trim() || null,
          status_page_id: mwPageId || null,
          starts_at: new Date(mwStart).toISOString(),
          ends_at: new Date(mwEnd).toISOString(),
          monitor_ids: mwMonitors,
          notify_subscribers: mwNotify,
        }),
      });
      setMwNotice(`Scheduled ${mwTitle}.`);
      setMwTitle("");
      setMwDesc("");
      setMwMonitors([]);
      setFormOpen(false);
      reload();
    } catch (err) {
      setMwErr(errText(err, editing ? "Could not save the window" : "Failed to schedule maintenance"));
    } finally {
      setMwSaving(false);
    }
  };

  const handleDeleteMaintenance = async (id: string) => {
    await api(`/api/v1/maintenance/${id}`, { method: "DELETE" });
    reload();
  };

  /** Ends a running window now: its monitors leave maintenance and subscribers hear it ended. */
  const handleEndNow = async (mw: MaintenanceItem) => {
    await api(`/api/v1/maintenance/${mw.id}`, {
      method: "PATCH",
      body: JSON.stringify({ ends_at: new Date().toISOString() }),
    });
    setMwNotice(`Ended ${mw.title}.`);
    reload();
  };

  const nowMs = Date.now();
  const sortedWindows = maintenances
    .map((mw) => ({ mw, state: windowState(mw, nowMs) }))
    .sort((a, b) => {
      if (a.state !== b.state) return STATE_RANK[a.state] - STATE_RANK[b.state];
      const ta = new Date(a.mw.starts_at).getTime();
      const tb = new Date(b.mw.starts_at).getTime();
      return a.state === "finished" ? tb - ta : ta - tb;
    });
  const byState = (s: WindowState) => sortedWindows.filter((w) => w.state === s);
  const active = byState("active");
  const scheduled = byState("scheduled");
  const finished = byState("finished");
  const empty = loaded && !loadErr && maintenances.length === 0;

  const scheduleButton = (
    <button type="button" onClick={openForm} className="pg-btn pg-btn--primary">
      <Plus aria-hidden="true" className="h-4 w-4" />
      <span>Schedule maintenance</span>
    </button>
  );

  const affectedText = (mw: MaintenanceItem) => {
    if (mw.monitor_ids.length === 0) {
      return { short: mw.status_page_id ? "Every monitor on the page" : "All monitors", full: undefined };
    }
    const names = mw.monitor_ids.map((id) => monitorById.get(id)?.name ?? "Deleted monitor");
    const shown = names.slice(0, 2).join(", ");
    const rest = names.length - 2;
    return {
      short: rest > 0 ? `${shown} and ${rest} more` : shown,
      full: names.join(", "),
    };
  };

  const renderRow = (mw: MaintenanceItem, state: WindowState) => {
    const page = mw.status_page_id ? pageById.get(mw.status_page_id) : undefined;
    const affected = affectedText(mw);
    const startMs = new Date(mw.starts_at).getTime();
    const endMs = new Date(mw.ends_at).getTime();
    const when =
      state === "scheduled"
        ? `starts ${relativeTime(mw.starts_at)}`
        : state === "active"
          ? `ends ${relativeTime(mw.ends_at)}`
          : `ended ${relativeTime(mw.ends_at)}`;
    return (
      <li key={mw.id} className="mw-grid text-[13px]">
        <div className="mw-cell--title min-w-0">
          <div
            className="truncate text-[13.5px] font-medium"
            style={state === "finished" ? { color: "var(--p-muted)" } : undefined}
            title={mw.title}
          >
            {mw.title}
          </div>
          {mw.description && (
            <div
              className="mt-0.5 text-[12.5px] lg:truncate"
              style={{ color: "var(--p-muted)" }}
              title={mw.description}
            >
              {firstSentence(mw.description)}
            </div>
          )}
        </div>
        <div className="mw-cell">
          <span className="mw-cell__label">Monitors</span>
          <span title={affected.full}>{affected.short}</span>
        </div>
        <div className="mw-cell">
          <span className="mw-cell__label">Shown on</span>
          {mw.status_page_id ? (
            <span title={page ? `/status/${page.slug}` : undefined}>{page ? page.title : "One status page"}</span>
          ) : (
            <span>All status pages</span>
          )}
          <span className="block text-[12.5px]" style={{ color: "var(--p-muted)" }}>
            {mw.notify_subscribers ? "Subscribers get notices" : "No subscriber notices"}
          </span>
        </div>
        <div className="mw-cell">
          <span className="mw-cell__label">When</span>
          <span className="pg-num text-[12.5px]">{formatDateTime(mw.starts_at)}</span>
          <span className="block" style={{ color: "var(--p-muted)" }}>
            to <span className="pg-num text-[12.5px]">{formatDateTime(mw.ends_at)}</span>
          </span>
        </div>
        <div className="mw-cell">
          <span className="mw-cell__label">Length</span>
          <span className="pg-num">{formatDuration(endMs - startMs)}</span>
          <span className="lg:block text-[12.5px]" style={{ color: "var(--p-muted)" }}>
            <span className="lg:hidden">, </span>
            {when}
          </span>
        </div>
        <div className="mw-cell--actions flex justify-end gap-0.5">
          {state !== "finished" && (
            <button
              type="button"
              onClick={() => openEdit(mw)}
              aria-label={`Edit maintenance ${mw.title}`}
              data-tip="Edit"
              data-tip-side="top"
              className="pg-icon-btn"
            >
              <Pencil className="h-4 w-4" />
            </button>
          )}
          {state === "active" && (
            <button
              type="button"
              onClick={() =>
                askConfirm({
                  title: "End maintenance now?",
                  body: (
                    <>
                      {mw.title} ends now. Its monitors report their real state again
                      {mw.notify_subscribers ? " and subscribers are told it has completed." : "."}
                    </>
                  ),
                  actionLabel: "End now",
                  run: () => handleEndNow(mw),
                })
              }
              aria-label={`End maintenance ${mw.title} now`}
              data-tip="End now"
              data-tip-side="top"
              className="pg-icon-btn"
            >
              <Square className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              askConfirm({
                title: state === "finished" ? "Delete maintenance window?" : "Cancel maintenance window?",
                body: (
                  <>
                    {mw.title} is removed from status pages
                    {state === "finished" ? "." : " and its monitors are no longer suppressed."}
                  </>
                ),
                actionLabel: state === "finished" ? "Delete window" : "Cancel and delete",
                run: () => handleDeleteMaintenance(mw.id),
              })
            }
            aria-label={`Delete maintenance ${mw.title}`}
            data-tip={state === "finished" ? "Delete" : "Cancel and delete"}
            data-tip-side="top"
            className="pg-icon-btn"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </li>
    );
  };

  const nextStart = scheduled[0]?.mw.starts_at;
  const soonestEnd = active.map((w) => w.mw.ends_at).sort()[0];
  const lastEnd = finished.map((w) => w.mw.ends_at).sort().at(-1);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Maintenance"
        description="Planned work windows. Alerts pause for the affected monitors while a window runs, and your status pages announce it."
        actions={empty ? undefined : scheduleButton}
      />

      {mwNotice && <Notice onDismiss={() => setMwNotice(null)}>{mwNotice}</Notice>}

      {!loaded ? (
        <div className="space-y-4" aria-busy="true" aria-label="Loading maintenance windows">
          <div className="pg-panel mw-kpis">
            {[0, 1, 2].map((i) => (
              <div key={i} className="pg-kpi gap-2">
                <div className="pg-skeleton h-3 w-20" />
                <div className="pg-skeleton h-6 w-10" />
                <div className="pg-skeleton h-3 w-28" />
              </div>
            ))}
          </div>
          <div className="pg-panel">
            <div className="pg-panel__head">
              <div className="pg-skeleton h-3.5 w-24" />
            </div>
            {[0, 1, 2].map((i) => (
              <div key={i} className="mw-grid">
                <div className="mw-cell--title space-y-1.5">
                  <div className="pg-skeleton h-3.5 w-48 max-w-full" />
                  <div className="pg-skeleton h-3 w-64 max-w-full" />
                </div>
                <div className="mw-cell hidden lg:block">
                  <div className="pg-skeleton h-3 w-32" />
                </div>
                <div className="mw-cell hidden lg:block">
                  <div className="pg-skeleton h-3 w-24" />
                </div>
                <div className="mw-cell">
                  <div className="pg-skeleton h-3 w-36" />
                </div>
                <div className="mw-cell hidden lg:block">
                  <div className="pg-skeleton h-3 w-12" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : loadErr ? (
        <div className="pg-panel flex flex-wrap items-center justify-between gap-3 p-4">
          <InlineError>{loadErr}</InlineError>
          <button type="button" onClick={reload} className="pg-btn pg-btn--secondary pg-btn--compact">
            <RotateCw aria-hidden="true" className="h-3.5 w-3.5" />
            Try again
          </button>
        </div>
      ) : empty ? (
        <div className="pg-panel">
          <EmptyState icon={CalendarClock} title="No maintenance windows" action={scheduleButton}>
            Schedule a window before planned work. Alerts pause for the affected monitors and your
            status pages tell visitors ahead of time.
          </EmptyState>
        </div>
      ) : (
        <>
          <div className="pg-panel mw-kpis" role="group" aria-label="Maintenance summary">
            <div className="pg-kpi">
              <span className="pg-kpi__label">In progress</span>
              <span className="pg-kpi__value">{active.length}</span>
              <span className="pg-kpi__meta">{soonestEnd ? `Ends ${relativeTime(soonestEnd)}` : "None right now"}</span>
            </div>
            <div className="pg-kpi">
              <span className="pg-kpi__label">Upcoming</span>
              <span className="pg-kpi__value">{scheduled.length}</span>
              <span className="pg-kpi__meta">{nextStart ? `Next starts ${relativeTime(nextStart)}` : "Nothing scheduled"}</span>
            </div>
            <div className="pg-kpi">
              <span className="pg-kpi__label">Completed</span>
              <span className="pg-kpi__value">{finished.length}</span>
              <span className="pg-kpi__meta">{lastEnd ? `Last ended ${relativeTime(lastEnd)}` : "None yet"}</span>
            </div>
          </div>

          {GROUPS.map(({ state, title }) => {
            const rows = byState(state);
            if (rows.length === 0) return null;
            const headId = `mw-group-${state}`;
            return (
              <section key={state} aria-labelledby={headId} className="pg-panel overflow-hidden">
                <div className="pg-panel__head">
                  <h2 id={headId} className="pg-section-title">
                    <WindowStateText state={state} label={title} />
                  </h2>
                  <span className="pg-num text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                    {rows.length} {rows.length === 1 ? "window" : "windows"}
                  </span>
                </div>
                <div className="mw-head" aria-hidden="true">
                  <span>Window</span>
                  <span>Affected monitors</span>
                  <span>Shown on</span>
                  <span>When</span>
                  <span>Length</span>
                  <span />
                </div>
                <ul>{rows.map(({ mw }) => renderRow(mw, state))}</ul>
              </section>
            );
          })}
        </>
      )}

      <Dialog
        open={formOpen}
        onClose={() => {
          if (!mwSaving) setFormOpen(false);
        }}
        title={editing ? "Edit maintenance window" : "Schedule maintenance"}
        description={
          editing
            ? "Changes apply at once: monitors enter or leave maintenance for the new times, and status pages show the new window."
            : "Suppresses incidents and alerts for the selected monitors during planned work, and announces the window on your status pages."
        }
        width={640}
      >
        <form
          onSubmit={handleCreateMaintenance}
          aria-label={editing ? "Edit maintenance window" : "Schedule maintenance"}
          className="space-y-4"
        >
          <div>
            <label htmlFor="mw-title" className="pg-label">
              Title
            </label>
            <input
              id="mw-title"
              type="text"
              required
              value={mwTitle}
              onChange={(e) => setMwTitle(e.target.value)}
              placeholder="Database primary kernel upgrade"
              className="pg-input"
            />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="mw-start" className="pg-label">
                Starts at <span className="font-normal" style={{ color: "var(--p-muted)" }}>({LOCAL_TIME_ZONE})</span>
              </label>
              <input
                id="mw-start"
                type="datetime-local"
                required
                value={mwStart}
                onChange={(e) => setMwStart(e.target.value)}
                aria-invalid={mwErr === RANGE_ERR || undefined}
                className="pg-input font-mono tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="mw-end" className="pg-label">
                Ends at <span className="font-normal" style={{ color: "var(--p-muted)" }}>({LOCAL_TIME_ZONE})</span>
              </label>
              <input
                id="mw-end"
                type="datetime-local"
                required
                value={mwEnd}
                onChange={(e) => setMwEnd(e.target.value)}
                aria-invalid={mwErr === RANGE_ERR || undefined}
                className="pg-input font-mono tabular-nums"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="mw-page" className="pg-label">
                Show on status page
              </label>
              <select
                id="mw-page"
                value={mwPageId}
                onChange={(e) => setMwPageId(e.target.value)}
                disabled={!!editing}
                aria-describedby={editing ? "mw-page-hint" : undefined}
                className="pg-select"
              >
                <option value="">All status pages</option>
                {pages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} (/status/{p.slug})
                  </option>
                ))}
              </select>
              {editing && (
                <p id="mw-page-hint" className="pg-hint">
                  A window stays on the page it was scheduled for.
                </p>
              )}
            </div>
            <div>
              <label htmlFor="mw-desc" className="pg-label">
                Notes for visitors and subscribers (optional)
              </label>
              <input
                id="mw-desc"
                type="text"
                value={mwDesc}
                onChange={(e) => setMwDesc(e.target.value)}
                placeholder="Expected 2-minute failover with zero data loss."
                className="pg-input"
              />
            </div>
          </div>

          {monitors.length > 0 && (
            <div>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div id="mw-monitors-label" className="pg-label">
                  Affected monitors
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-[12.5px] tabular-nums" style={{ color: "var(--p-muted)" }}>
                    {mwMonitors.length === 0
                      ? mwPageId
                        ? "Monitors on this page"
                        : "All monitors"
                      : `${mwMonitors.length} of ${monitors.length}`}
                  </span>
                  {mwMonitors.length > 0 && (
                    <button type="button" onClick={() => setMwMonitors([])} className="pg-link text-[12.5px]">
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <p id="mw-monitors-hint" className="mb-2 text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                {mwPageId
                  ? "Leave all unselected to suppress the monitors shown on this status page."
                  : "Leave all unselected to suppress every monitor in the organization."}
              </p>
              <div
                role="group"
                aria-labelledby="mw-monitors-label"
                aria-describedby="mw-monitors-hint"
                className="flex max-h-[220px] flex-wrap gap-1.5 overflow-y-auto"
              >
                {monitors.map((m) => {
                  const on = mwMonitors.includes(m.id);
                  return (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleMwMonitor(m.id)}
                      className="pg-filter min-h-[30px] px-2.5 text-[12.5px]"
                    >
                      {on && <Check aria-hidden="true" className="h-3 w-3" strokeWidth={2.5} />}
                      {m.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <CheckboxRow
            checked={mwNotify}
            onChange={setMwNotify}
            hint="Subscribers hear when you schedule it (if it starts later), when it starts, when it ends, and when you move a window that has not started."
          >
            Notify status page subscribers about this window
          </CheckboxRow>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4" style={{ borderColor: "var(--p-line)" }}>
            {mwErr && (
              <div className="mr-auto min-w-0">
                <InlineError>{mwErr}</InlineError>
              </div>
            )}
            <button type="button" onClick={() => setFormOpen(false)} disabled={mwSaving} className="pg-btn pg-btn--secondary">
              Cancel
            </button>
            <button type="submit" disabled={mwSaving} className="pg-btn pg-btn--primary">
              <span>
                {editing
                  ? mwSaving
                    ? "Saving..."
                    : "Save changes"
                  : mwSaving
                    ? "Scheduling..."
                    : "Schedule maintenance"}
              </span>
              <ArrowGlyph />
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

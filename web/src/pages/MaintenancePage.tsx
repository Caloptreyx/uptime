import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { useConfirm } from "../components/Confirm";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Notice } from "../components/Notice";
import { PageHeader, Section } from "../components/PageHeader";
import { StatusText } from "../components/StatusBadge";
import { type MaintenanceItem, type MonitorItem, type StatusPageItem, api } from "../lib/api";
import { formatDateTime, listNames, plural, zoneName } from "../lib/format";
import { useMonitorData } from "../lib/monitor-data";
import { formatDuration, relativeTime } from "../lib/time";
import "../styles/maintenance.css";

type WindowState = "active" | "scheduled" | "finished";

const DAY = 86_400_000;
const PLAN_DAYS = 14;

function windowState(mw: MaintenanceItem, now: number): WindowState {
  if (now < new Date(mw.starts_at).getTime()) return "scheduled";
  return now <= new Date(mw.ends_at).getTime() ? "active" : "finished";
}

/** Planned work: a two-week plan, the windows ahead and the ones behind. */
export function MaintenancePage() {
  const { monitors } = useMonitorData();
  const [windows, setWindows] = useState<MaintenanceItem[] | null>(null);
  const [pages, setPages] = useState<StatusPageItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<{ editing: MaintenanceItem | null } | null>(null);
  const [ask, confirmDialog] = useConfirm();

  const load = useCallback(() => {
    api<MaintenanceItem[]>("/api/v1/maintenance")
      .then((list) => {
        setWindows(list);
        setError(null);
      })
      .catch((err: unknown) => {
        setWindows((prev) => prev ?? []);
        setError(err instanceof Error ? err.message : "Could not load the maintenance windows");
      });
  }, []);

  useEffect(() => {
    load();
    api<StatusPageItem[]>("/api/v1/status-pages")
      .then(setPages)
      .catch(() => {});
  }, [load]);

  const names = useMemo(() => new Map((monitors ?? []).map((m) => [m.id, m.name])), [monitors]);
  const now = Date.now();
  const byStart = (a: MaintenanceItem, b: MaintenanceItem) => a.starts_at.localeCompare(b.starts_at);
  const of = (s: WindowState) => (windows ?? []).filter((mw) => windowState(mw, now) === s).sort(byStart);
  const ahead = [...of("active"), ...of("scheduled")];
  const past = of("finished").reverse();

  const affected = (mw: MaintenanceItem) =>
    mw.monitor_ids.length === 0
      ? mw.status_page_id
        ? "every monitor on the page"
        : "every monitor"
      : listNames(mw.monitor_ids.map((id) => names.get(id) ?? "a deleted monitor"));
  const shownOn = (mw: MaintenanceItem) =>
    mw.status_page_id ? (pages.find((p) => p.id === mw.status_page_id)?.title ?? "one status page") : "all status pages";

  const remove = (mw: MaintenanceItem, finished: boolean) =>
    ask({
      title: finished ? `Delete ${mw.title}?` : `Cancel ${mw.title}?`,
      body: finished
        ? "It disappears from this list and from status pages."
        : "It disappears from status pages, and its monitors raise alerts as usual.",
      action: finished ? "Delete window" : "Cancel window",
      run: async () => {
        await api(`/api/v1/maintenance/${mw.id}`, { method: "DELETE" });
        load();
      },
    });

  const endNow = (mw: MaintenanceItem) =>
    ask({
      title: `End ${mw.title} now?`,
      body: `Its monitors report their real state again${mw.notify_subscribers ? ", and subscribers hear that it is over." : "."}`,
      action: "End now",
      run: async () => {
        await api(`/api/v1/maintenance/${mw.id}`, {
          method: "PATCH",
          body: JSON.stringify({ ends_at: new Date().toISOString() }),
        });
        setNotice(`Ended ${mw.title}.`);
        load();
      },
    });

  const schedule = (
    <button type="button" onClick={() => setForm({ editing: null })} className="pg-btn pg-btn--primary">
      Schedule maintenance
    </button>
  );

  return (
    <div className="space-y-9">
      <PageHeader
        title="Maintenance"
        description="While a window runs, its monitors raise no alerts and status pages announce the work."
        actions={windows !== null && windows.length > 0 && schedule}
      />

      {notice && <Notice onDismiss={() => setNotice(null)}>{notice}</Notice>}
      {error && (
        <Notice
          tone="down"
          action={
            <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
              Try again
            </button>
          }
        >
          {error}
        </Notice>
      )}

      {windows === null ? (
        <div className="space-y-3" role="status" aria-label="Loading maintenance windows">
          <div className="pg-skeleton h-44" />
          <div className="pg-skeleton h-32" />
        </div>
      ) : windows.length === 0 ? (
        !error && (
          <div className="pg-panel">
            <EmptyState title="Nothing is planned" action={schedule}>
              Schedule a window before planned work, so nobody is paged for it and visitors know ahead of time.
            </EmptyState>
          </div>
        )
      ) : (
        <>
          <Plan windows={ahead} now={now} />

          <Section id="ahead-heading" title="Running and upcoming">
            {ahead.length === 0 ? (
              <p className="pg-panel px-5 py-4">No window is running or planned.</p>
            ) : (
              <ul className="space-y-3">
                {ahead.map((mw) => {
                  const active = windowState(mw, now) === "active";
                  const start = new Date(mw.starts_at);
                  return (
                    <li key={mw.id} className="pg-panel mw">
                      <time dateTime={mw.starts_at} className="mw__date" data-active={active}>
                        <span>{start.toLocaleDateString(undefined, { weekday: "short" })}</span>
                        <b>{start.getDate()}</b>
                        <span>{start.toLocaleDateString(undefined, { month: "short" })}</span>
                      </time>
                      <div className="min-w-0 flex-1">
                        <h3 className="text-[21px] leading-tight [overflow-wrap:anywhere]">{mw.title}</h3>
                        <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5">
                          {active ? (
                            <StatusText state="maintenance" label={`Running, ends ${relativeTime(mw.ends_at)}`} />
                          ) : (
                            <b className="font-semibold">Starts {relativeTime(mw.starts_at)}</b>
                          )}
                          <span className="pg-num">
                            {formatDateTime(mw.starts_at)} to {formatDateTime(mw.ends_at)}
                          </span>
                          <span className="pg-muted pg-num">
                            {formatDuration(new Date(mw.ends_at).getTime() - start.getTime())}
                          </span>
                        </p>
                        {mw.description && <p className="mt-2 max-w-[80ch]">{mw.description}</p>}
                        <p className="pg-muted mt-2">
                          Covers {affected(mw)}. Shown on {shownOn(mw)}.{" "}
                          {mw.notify_subscribers ? "Subscribers are told." : "Subscribers are not told."}
                        </p>
                      </div>
                      <div className="mw__actions">
                        <button type="button" onClick={() => setForm({ editing: mw })} className="pg-btn pg-btn--secondary">
                          Edit
                        </button>
                        {active && (
                          <button type="button" onClick={() => endNow(mw)} className="pg-btn pg-btn--secondary">
                            End now
                          </button>
                        )}
                        <button type="button" onClick={() => remove(mw, false)} className="pg-btn">
                          Cancel window
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>

          {past.length > 0 && (
            <Section id="past-heading" title="Finished" aside={<span className="pg-num">{past.length}</span>}>
              <div className="pg-panel overflow-hidden">
                <table className="pg-table pg-table--stack">
                  <thead>
                    <tr>
                      <th scope="col">Window</th>
                      <th scope="col">Covered</th>
                      <th scope="col">Started</th>
                      <th scope="col">Length</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {past.map((mw) => (
                      <tr key={mw.id}>
                        <td className="font-semibold">{mw.title}</td>
                        <td data-label="Covered">{affected(mw)}</td>
                        <td data-label="Started" className="pg-num">
                          {formatDateTime(mw.starts_at)}
                        </td>
                        <td data-label="Length" className="pg-num">
                          {formatDuration(new Date(mw.ends_at).getTime() - new Date(mw.starts_at).getTime())}
                        </td>
                        <td className="pg-right">
                          <button
                            type="button"
                            onClick={() => remove(mw, true)}
                            className="pg-btn pg-btn--compact"
                            aria-label={`Delete ${mw.title}`}
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          )}
        </>
      )}

      <WindowDialog
        form={form}
        monitors={monitors ?? []}
        pages={pages}
        onClose={() => setForm(null)}
        onSaved={(message) => {
          setNotice(message);
          load();
        }}
      />
      {confirmDialog}
    </div>
  );
}

/** Two weeks from today, one lane per window: planned track is hollow, like a line under works. */
function Plan({ windows, now }: { windows: MaintenanceItem[]; now: number }) {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const from = midnight.getTime();
  const span = PLAN_DAYS * DAY;
  const pct = (t: number) => Math.min(100, Math.max(0, ((t - from) / span) * 100));
  const lanes = windows.filter((mw) => new Date(mw.starts_at).getTime() < from + span);
  const later = windows.length - lanes.length;
  return (
    <section className="pg-panel plan" aria-label={`Next ${PLAN_DAYS} days`}>
      <div className="plan__days" aria-hidden="true">
        {Array.from({ length: PLAN_DAYS }, (_, i) => {
          const day = new Date(from + i * DAY + DAY / 2);
          return (
            <span key={day.getTime()} data-today={i === 0} data-weekend={day.getDay() === 0 || day.getDay() === 6}>
              <span>{day.toLocaleDateString(undefined, { weekday: "short" })}</span>
              <b>{day.getDate()}</b>
            </span>
          );
        })}
      </div>
      <ul className="plan__lanes">
        {lanes.map((mw) => {
          const left = pct(new Date(mw.starts_at).getTime());
          const width = Math.max(0.8, pct(new Date(mw.ends_at).getTime()) - left);
          return (
            <li key={mw.id}>
              <span className="plan__bar" style={{ left: `${left}%`, width: `${width}%` }} />
              <span
                className="plan__name"
                style={left < 60 ? { left: `calc(${left + width}% + 10px)` } : { right: `calc(${100 - left}% + 10px)` }}
              >
                {mw.title}
              </span>
            </li>
          );
        })}
        {lanes.length === 0 && <li className="pg-muted">Nothing is planned in the next two weeks.</li>}
        <li className="plan__now" style={{ left: `${pct(now)}%` }} aria-hidden="true" />
      </ul>
      {later > 0 && <p className="pg-muted">{plural(later, "window")} later than that.</p>}
    </section>
  );
}

function toLocalInput(t: number | string): string {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function WindowDialog({
  form,
  onClose,
  ...rest
}: {
  form: { editing: MaintenanceItem | null } | null;
  monitors: MonitorItem[];
  pages: StatusPageItem[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const editing = form?.editing ?? null;
  return (
    <Dialog
      open={form !== null}
      onClose={onClose}
      title={editing ? "Edit maintenance" : "Schedule maintenance"}
      description={
        editing
          ? "Changes apply at once: monitors enter or leave maintenance with the new times."
          : "Alerts stay quiet while it runs, and status pages announce it."
      }
      width={680}
    >
      <WindowForm editing={editing} onClose={onClose} {...rest} />
    </Dialog>
  );
}

function WindowForm({
  editing,
  monitors,
  pages,
  onClose,
  onSaved,
}: {
  editing: MaintenanceItem | null;
  monitors: MonitorItem[];
  pages: StatusPageItem[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [title, setTitle] = useState(editing?.title ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [pageId, setPageId] = useState(editing?.status_page_id ?? "");
  const [start, setStart] = useState(() => toLocalInput(editing?.starts_at ?? Date.now() + 15 * 60_000));
  const [end, setEnd] = useState(() => toLocalInput(editing?.ends_at ?? Date.now() + 75 * 60_000));
  const [chosen, setChosen] = useState<string[]>(editing?.monitor_ids ?? []);
  const [notify, setNotify] = useState(editing?.notify_subscribers ?? true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const badRange = new Date(end).getTime() <= new Date(start).getTime();
  const zone = zoneName();

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (badRange) {
      setError("The end must be after the start.");
      return;
    }
    setError(null);
    setSaving(true);
    const body = {
      title,
      starts_at: new Date(start).toISOString(),
      ends_at: new Date(end).toISOString(),
      monitor_ids: chosen,
      notify_subscribers: notify,
    };
    try {
      if (editing) {
        await api(`/api/v1/maintenance/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify({ ...body, description: description.trim() }),
        });
      } else {
        await api("/api/v1/maintenance", {
          method: "POST",
          body: JSON.stringify({ ...body, description: description.trim() || null, status_page_id: pageId || null }),
        });
      }
      onSaved(editing ? `Saved ${title}.` : `Scheduled ${title}.`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the window");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-4">
      <div>
        <label htmlFor="mw-title" className="pg-label">
          Title
        </label>
        <input
          id="mw-title"
          type="text"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Database primary kernel upgrade"
          className="pg-input"
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {(
          [
            ["mw-start", "Starts", start, setStart],
            ["mw-end", "Ends", end, setEnd],
          ] as const
        ).map(([id, label, value, set]) => (
          <div key={id}>
            <label htmlFor={id} className="pg-label">
              {label}, {zone}
            </label>
            <input
              id={id}
              type="datetime-local"
              required
              value={value}
              onChange={(e) => set(e.target.value)}
              aria-invalid={(error !== null && badRange) || undefined}
              className="pg-input pg-num"
            />
          </div>
        ))}
      </div>
      <div>
        <label htmlFor="mw-desc" className="pg-label">
          What visitors should know (optional)
        </label>
        <input
          id="mw-desc"
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Expect up to 2 minutes of read-only mode."
          className="pg-input"
        />
      </div>
      <div>
        <label htmlFor="mw-page" className="pg-label">
          Shown on
        </label>
        <select
          id="mw-page"
          value={pageId}
          onChange={(e) => setPageId(e.target.value)}
          disabled={editing !== null}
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
      {monitors.length > 0 && (
        <fieldset aria-describedby="mw-monitors-hint">
          <legend className="pg-label">Monitors</legend>
          <div className="grid max-h-[232px] gap-1.5 overflow-y-auto sm:grid-cols-2">
            {monitors.map((m) => (
              <label key={m.id} className="pg-choice !shadow-none">
                <input
                  type="checkbox"
                  checked={chosen.includes(m.id)}
                  onChange={(e) =>
                    setChosen((prev) => (e.target.checked ? [...prev, m.id] : prev.filter((x) => x !== m.id)))
                  }
                  className="pg-check"
                />
                <span className="min-w-0 truncate">{m.name}</span>
              </label>
            ))}
          </div>
          <p id="mw-monitors-hint" className="pg-hint">
            {chosen.length > 0
              ? `${plural(chosen.length, "monitor")} selected.`
              : pageId
                ? "None selected: the window covers every monitor on that page."
                : "None selected: the window covers every monitor of the organization."}
          </p>
        </fieldset>
      )}
      <label className="flex cursor-pointer items-start gap-3 py-1">
        <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="pg-check mt-0.5" />
        <span>
          Tell status page subscribers
          <span className="pg-muted block">
            When you schedule it for later, when it starts, when it ends, and when you move it before it starts.
          </span>
        </span>
      </label>
      {error && (
        <p role="alert" className="pg-field-error">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onClose} disabled={saving} className="pg-btn pg-btn--secondary">
          Cancel
        </button>
        <button type="submit" disabled={saving} className="pg-btn pg-btn--primary">
          {saving ? "Saving" : editing ? "Save changes" : "Schedule maintenance"}
        </button>
      </div>
    </form>
  );
}

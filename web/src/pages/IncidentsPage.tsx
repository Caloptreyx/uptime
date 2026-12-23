import { ChevronDown } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { EmptyState } from "../components/EmptyState";
import { IncidentStops } from "../components/IncidentStops";
import { Notice } from "../components/Notice";
import { PageHeader, Section } from "../components/PageHeader";
import { StatusBadge, StatusGlyph, type UiState } from "../components/StatusBadge";
import { type IncidentDetail, type IncidentItem, api } from "../lib/api";
import { capitalize, formatDateTime, plural, shortError } from "../lib/format";
import { useMonitorData } from "../lib/monitor-data";
import { formatDuration, relativeTime } from "../lib/time";
import { DeclareDialog, EditDialog } from "./incidents/IncidentDialogs";
import { UpdateDialog } from "./incidents/UpdateDialog";
import "../styles/incidents.css";

/** The next word an open incident usually gets. */
const NEXT_STATUS: Record<string, string> = {
  investigating: "identified",
  acknowledged: "identified",
  identified: "monitoring",
  monitoring: "resolved",
};

function severityState(severity: string): UiState {
  return severity === "minor" ? "degraded" : "down";
}

function lasted(inc: IncidentItem, now: number) {
  const end = inc.resolved_at ? new Date(inc.resolved_at).getTime() : now;
  return formatDuration(end - new Date(inc.started_at).getTime());
}

export function IncidentsPage({ liveTick }: { liveTick: number }) {
  const { monitors } = useMonitorData();
  const [params, setParams] = useSearchParams();
  const wanted = params.get("incident");
  const [incidents, setIncidents] = useState<IncidentItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, IncidentDetail | { failed: string }>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(wanted ? [wanted] : []));
  const [declaring, setDeclaring] = useState(false);
  const [editing, setEditing] = useState<IncidentItem | null>(null);
  const [updating, setUpdating] = useState<{ incident: IncidentItem; status: string } | null>(null);
  const scrolledTo = useRef<string | null>(null);

  const loadDetail = useCallback((id: string) => {
    api<IncidentDetail>(`/api/v1/incidents/${id}`)
      .then((d) => setDetails((prev) => ({ ...prev, [id]: d })))
      .catch((err: unknown) =>
        setDetails((prev) => ({
          ...prev,
          [id]: { failed: err instanceof Error ? err.message : "Could not load the updates" },
        })),
      );
  }, []);

  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  const load = useCallback(() => {
    api<IncidentItem[]>("/api/v1/incidents")
      .then((rows) => {
        setIncidents(rows);
        setError(null);
        // Open incidents show their latest update; closed ones load when opened.
        for (const inc of rows) if (!inc.resolved_at || expandedRef.current.has(inc.id)) loadDetail(inc.id);
      })
      .catch((err: unknown) => {
        setIncidents((prev) => prev ?? []);
        setError(err instanceof Error ? err.message : "Could not load incidents");
      });
  }, [loadDetail]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload on live ticks
  useEffect(load, [liveTick, load]);

  // A link to one incident (?incident=...) opens it and brings it into view, once.
  useEffect(() => {
    if (!wanted || !incidents || scrolledTo.current === wanted) return;
    scrolledTo.current = wanted;
    setExpanded((prev) => new Set(prev).add(wanted));
    loadDetail(wanted);
    requestAnimationFrame(() => document.getElementById(`incident-${wanted}`)?.scrollIntoView({ block: "start" }));
  }, [wanted, incidents, loadDetail]);

  const names = useMemo(() => new Map((monitors ?? []).map((m) => [m.id, m.name])), [monitors]);
  const open = (incidents ?? []).filter((i) => !i.resolved_at);
  const closed = (incidents ?? []).filter((i) => i.resolved_at);
  const now = Date.now();

  const toggle = (id: string) => {
    if (!expanded.has(id)) loadDetail(id);
    else if (id === wanted) setParams({}, { replace: true });
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const declare = (
    <button type="button" onClick={() => setDeclaring(true)} className="pg-btn pg-btn--primary">
      Declare incident
    </button>
  );

  return (
    <div className="space-y-9">
      <PageHeader
        title={incidents && open.length > 0 ? `${plural(open.length, "open incident")}` : "Incidents"}
        description="Uptime opens one when enough regions agree that a monitor is down, or when AlertManager fires."
        actions={incidents !== null && incidents.length > 0 && declare}
      />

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

      {incidents === null ? (
        <div className="space-y-3" role="status" aria-label="Loading incidents">
          <div className="pg-skeleton h-60" />
          <div className="pg-skeleton h-60" />
        </div>
      ) : incidents.length === 0 ? (
        !error && (
          <div className="pg-panel">
            <EmptyState title="No incident so far" action={declare}>
              When a monitor goes down, its incident shows up here with every update. Declare one by hand to tell
              visitors about a problem Uptime cannot see.
            </EmptyState>
          </div>
        )
      ) : (
        <>
          {open.length > 0 ? (
            <ul className="space-y-3">
              {open.map((inc) => (
                <li key={inc.id} id={`incident-${inc.id}`}>
                  <OpenIncident
                    incident={inc}
                    detail={details[inc.id]}
                    monitor={inc.monitor_id ? names.get(inc.monitor_id) : undefined}
                    now={now}
                    expanded={expanded.has(inc.id)}
                    onToggle={() => toggle(inc.id)}
                    onUpdate={(status) => setUpdating({ incident: inc, status })}
                    onEdit={() => setEditing(inc)}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="pg-panel flex items-center gap-3 px-5 py-4 text-[17px] font-semibold">
              <StatusGlyph state="up" size={14} />
              No incident is open.
            </p>
          )}

          <Section
            id="resolved-heading"
            title="Resolved"
            aside={closed.length > 0 && <span className="pg-num">{closed.length}</span>}
          >
            {closed.length === 0 ? (
              <p className="pg-panel px-5 py-4">Resolved incidents move here with all their updates.</p>
            ) : (
              <ul className="pg-panel overflow-hidden">
                {closed.map((inc) => {
                  const isOpen = expanded.has(inc.id);
                  const monitor = inc.monitor_id ? names.get(inc.monitor_id) : undefined;
                  return (
                    <li key={inc.id} id={`incident-${inc.id}`} className="ic-past">
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        aria-controls={`updates-${inc.id}`}
                        onClick={() => toggle(inc.id)}
                        className="ic-past__row"
                      >
                        <span className="pg-num ic-past__date">{formatDateTime(inc.started_at)}</span>
                        <span className="ic-past__title">
                          {inc.title}
                          {monitor && !inc.title.includes(monitor) && <span className="pg-muted font-normal"> {monitor}</span>}
                        </span>
                        <span className="pg-muted">{capitalize(inc.severity)}</span>
                        <span className="pg-num">lasted {lasted(inc, now)}</span>
                        <ChevronDown aria-hidden="true" />
                      </button>
                      {isOpen && (
                        <div id={`updates-${inc.id}`} className="ic-past__body">
                          <IncidentBody incident={inc} detail={details[inc.id]} monitor={monitor} />
                          <div className="flex flex-wrap gap-2 pt-5">
                            <button
                              type="button"
                              className="pg-btn pg-btn--secondary"
                              onClick={() => setUpdating({ incident: inc, status: "resolved" })}
                            >
                              Post update
                            </button>
                            <button type="button" className="pg-btn" onClick={() => setEditing(inc)}>
                              Edit
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
        </>
      )}

      <DeclareDialog
        open={declaring}
        onClose={() => setDeclaring(false)}
        monitors={monitors ?? []}
        onCreated={(created) => {
          setDetails((prev) => ({ ...prev, [created.id]: created }));
          load();
        }}
      />
      <EditDialog incident={editing} onClose={() => setEditing(null)} onSaved={load} />
      <UpdateDialog
        incident={updating?.incident ?? null}
        status={updating?.status ?? "identified"}
        onClose={() => setUpdating(null)}
        onPosted={() => {
          if (updating) loadDetail(updating.incident.id);
          load();
        }}
      />
    </div>
  );
}

type Loaded = IncidentDetail | { failed: string } | undefined;

function OpenIncident({
  incident: inc,
  detail,
  monitor,
  now,
  expanded,
  onToggle,
  onUpdate,
  onEdit,
}: {
  incident: IncidentItem;
  detail: Loaded;
  monitor: string | undefined;
  now: number;
  expanded: boolean;
  onToggle: () => void;
  onUpdate: (status: string) => void;
  onEdit: () => void;
}) {
  const state = severityState(inc.severity);
  const updates = detail && "updates" in detail ? detail.updates : null;
  const latest = updates?.[updates.length - 1];
  return (
    <article className="pg-board ic" data-tone={state} aria-labelledby={`title-${inc.id}`}>
      <div className="ic__head">
        <StatusBadge state={state} label={capitalize(inc.severity)} />
        {inc.monitor_id && (
          <Link to={`/monitors/${inc.monitor_id}`} className="pg-link">
            {monitor ?? "Affected monitor"}
          </Link>
        )}
        <span className="pg-muted">
          {inc.auto_created ? "Opened by Uptime" : inc.created_by ? `Declared by ${inc.created_by}` : "Declared by hand"}
        </span>
        <span className="pg-num ml-auto font-semibold">open {lasted(inc, now)}</span>
      </div>
      <h2 id={`title-${inc.id}`} className="ic__title">
        {inc.title}
      </h2>
      <div className="ic__stops">
        <IncidentStops status={inc.status} />
      </div>
      {latest ? (
        <p className="ic__latest" title={latest.message}>
          {inc.auto_created && latest.status === "investigating" && inc.cause ? shortError(inc.cause) : latest.message}
          <span className="pg-muted"> {relativeTime(latest.created_at)}</span>
        </p>
      ) : (
        !detail && <div className="pg-skeleton mt-6 h-6 w-3/4" />
      )}
      <div className="ic__actions">
        <button
          type="button"
          className="pg-btn pg-btn--primary"
          onClick={() => onUpdate(NEXT_STATUS[inc.status] ?? "identified")}
        >
          Post update
        </button>
        {!inc.acknowledged_at && inc.status === "investigating" && (
          <button type="button" className="pg-btn pg-btn--secondary" onClick={() => onUpdate("acknowledged")}>
            Acknowledge
          </button>
        )}
        <button type="button" className="pg-btn pg-btn--secondary" onClick={() => onUpdate("resolved")}>
          Resolve
        </button>
        <button type="button" className="pg-btn" onClick={onEdit}>
          Edit
        </button>
        <button
          type="button"
          className="pg-btn sm:ml-auto"
          aria-expanded={expanded}
          aria-controls={`updates-${inc.id}`}
          onClick={onToggle}
        >
          {expanded ? "Hide updates" : updates ? plural(updates.length, "update") : "Updates"}
          <ChevronDown aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
        </button>
      </div>
      {expanded && (
        <div id={`updates-${inc.id}`} className="ic__body">
          <IncidentBody incident={inc} detail={detail} monitor={monitor} />
        </div>
      )}
    </article>
  );
}

/** Every update on a line, newest first, and what is known about the incident beside it. */
function IncidentBody({
  incident: inc,
  detail,
  monitor,
}: {
  incident: IncidentItem;
  detail: Loaded;
  monitor: string | undefined;
}) {
  if (!detail) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading updates">
        <div className="pg-skeleton h-5 w-1/2" />
        <div className="pg-skeleton h-5 w-2/3" />
      </div>
    );
  }
  if ("failed" in detail) return <p role="alert">{detail.failed}</p>;
  return (
    <div className="ic-body">
      {detail.updates.length === 0 ? (
        <p className="pg-muted">No update was posted.</p>
      ) : (
        <ol className="pg-log min-w-0">
          {[...detail.updates].reverse().map((u) => (
            <li key={u.id}>
              <p>
                <b className="font-semibold">{capitalize(u.status)}</b>
                <span className="pg-muted pg-num" title={relativeTime(u.created_at)}>
                  {" "}
                  {formatDateTime(u.created_at)}
                  {u.created_by && ` by ${u.created_by}`}
                </span>
              </p>
              <p className="mt-0.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{u.message}</p>
            </li>
          ))}
        </ol>
      )}
      <dl className="ic-facts">
        <div>
          <dt>Monitor</dt>
          <dd>
            {inc.monitor_id ? (
              <Link to={`/monitors/${inc.monitor_id}`} className="pg-link">
                {monitor ?? "Open monitor"}
              </Link>
            ) : (
              "None in particular"
            )}
          </dd>
        </div>
        <div>
          <dt>Started</dt>
          <dd>{formatDateTime(inc.started_at)}</dd>
        </div>
        {inc.acknowledged_at && (
          <div>
            <dt>Acknowledged</dt>
            <dd>{formatDateTime(inc.acknowledged_at)}</dd>
          </div>
        )}
        {inc.resolved_at && (
          <div>
            <dt>Resolved</dt>
            <dd>{formatDateTime(inc.resolved_at)}</dd>
          </div>
        )}
        {inc.cause && (
          <div>
            <dt>Cause</dt>
            <dd className="[overflow-wrap:anywhere]">{inc.cause}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

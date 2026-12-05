import { Activity, RotateCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { EmptyState } from "../components/EmptyState";
import { groupMonitors, monitorFigure } from "../components/MonitorListPane";
import { PageHeader } from "../components/PageHeader";
import { StatusGlyph, StatusText, type UiState, uiState } from "../components/StatusBadge";
import { TickStrip } from "../components/TickStrip";
import {
  type HistorySlot,
  type IncidentItem,
  type MaintenanceItem,
  type MonitorDetail,
  type MonitorItem,
  type WorkerItem,
  api,
} from "../lib/api";
import { formatPct } from "../lib/format";
import { useMonitorData } from "../lib/monitor-data";
import { getMonitorTypeMeta } from "../lib/monitor-types";
import { formatDuration, relativeTime } from "../lib/time";
import "../styles/overview.css";

const TICKER_LIMIT = 5;

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** First sentence of a raw error; the full text goes in a title. */
function firstSentence(text: string): string {
  const t = text.trim();
  const m = t.match(/^(.+?[.!?])(\s|$)/);
  return m ? m[1] : t;
}

function capitalize(s: string) {
  return s ? s[0].toUpperCase() + s.slice(1).replace(/_/g, " ") : s;
}

/** Words for the group summary ("1 down, 2 degraded, 5 up"). */
const SUMMARY_WORD: Record<UiState, string> = {
  down: "down",
  degraded: "degraded",
  maintenance: "in maintenance",
  pending: "pending",
  up: "up",
  paused: "paused",
};
const SUMMARY_ORDER: UiState[] = ["down", "degraded", "maintenance", "pending", "up", "paused"];

interface Extras {
  incidents: IncidentItem[] | null;
  maintenance: MaintenanceItem[] | null;
  workers: WorkerItem[] | null;
  incidentsError: string | null;
}

export function OverviewPage({ liveTick }: { liveTick: number }) {
  const { monitors, groups, overview, history, error, reload } = useMonitorData();
  const [extras, setExtras] = useState<Extras>({
    incidents: null,
    maintenance: null,
    workers: null,
    incidentsError: null,
  });
  const [retryTick, setRetryTick] = useState(0);
  const [lastErrors, setLastErrors] = useState<Record<string, string | null>>({});

  const retry = useCallback(() => {
    setRetryTick((n) => n + 1);
    reload();
  }, [reload]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: liveTick and retryTick drive refreshes
  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([
      api<IncidentItem[]>("/api/v1/incidents"),
      api<MaintenanceItem[]>("/api/v1/maintenance"),
      api<WorkerItem[]>("/api/v1/workers"),
    ]).then(([inc, mw, wk]) => {
      if (cancelled) return;
      setExtras((prev) => ({
        incidents:
          inc.status === "fulfilled" ? inc.value.filter((i) => !i.resolved_at) : prev.incidents,
        incidentsError:
          inc.status === "rejected"
            ? inc.reason instanceof Error
              ? inc.reason.message
              : "Could not load incidents"
            : null,
        maintenance: mw.status === "fulfilled" ? mw.value : (prev.maintenance ?? []),
        workers: wk.status === "fulfilled" ? wk.value : prev.workers,
      }));
    });
    return () => {
      cancelled = true;
    };
  }, [liveTick, retryTick]);

  // The last error of each down monitor, fetched once per outage (keyed by status_since).
  const downKeys = (monitors ?? [])
    .filter((m) => uiState(m.status, m.paused) === "down")
    .map((m) => `${m.id}@${m.status_since}`);
  const downKey = downKeys.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: downKey captures the down set
  useEffect(() => {
    let cancelled = false;
    for (const key of downKeys) {
      if (key in lastErrors) continue;
      const id = key.split("@")[0];
      api<MonitorDetail>(`/api/v1/monitors/${id}`)
        .then((d) => {
          const err =
            d.regions.find((r) => r.status === "down" && r.last_error)?.last_error ??
            d.regions.find((r) => r.last_error)?.last_error ??
            d.recent_checks.find((c) => c.error)?.error ??
            null;
          if (!cancelled) setLastErrors((prev) => ({ ...prev, [key]: err }));
        })
        .catch(() => {
          if (!cancelled) setLastErrors((prev) => ({ ...prev, [key]: null }));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [downKey]);

  const loading = monitors === null;
  const list = monitors ?? [];
  const fresh = !loading && list.length === 0 && !error;
  const failed = !loading && list.length === 0 && error !== null;

  const byId = useMemo(() => new Map(list.map((m) => [m.id, m])), [list]);
  const groupName = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups]);
  const grouped = useMemo(() => groupMonitors(list, groups), [list, groups]);

  const counts = useMemo(() => {
    const c: Record<UiState, number> = {
      up: 0,
      degraded: 0,
      down: 0,
      maintenance: 0,
      paused: 0,
      pending: 0,
    };
    for (const m of list) c[uiState(m.status, m.paused)] += 1;
    return c;
  }, [list]);

  const now = Date.now();
  const incidentCause = new Map<string, string>();
  for (const inc of extras.incidents ?? []) {
    if (inc.monitor_id && inc.cause) incidentCause.set(inc.monitor_id, inc.cause);
  }

  const regions = extras.workers
    ? new Set(extras.workers.filter((w) => w.online).map((w) => w.region)).size
    : null;
  const description = loading
    ? null
    : list.length === 0
      ? "Every monitor in this workspace on one screen, worst first."
      : [
          plural(list.length, "monitor"),
          groups.length > 0 ? ` in ${plural(grouped.filter((g) => g.id).length, "group")}` : "",
          regions ? `, checked from ${plural(regions, "region")}` : "",
        ].join("");

  const healthSummary =
    counts.down > 0
      ? `${plural(counts.down, "monitor")} reporting down`
      : counts.degraded > 0
        ? `${plural(counts.degraded, "monitor")} degraded`
        : list.length > 0
          ? `All ${plural(counts.up, "active monitor")} operational`
          : "Ready for your first monitor";

  const addMonitor = (
    <Link to="/monitors/new" className="pg-btn pg-btn--primary">
      <span>Add monitor</span>
      <ArrowGlyph />
    </Link>
  );

  return (
    <div className="pg-enter ov-root space-y-5">
      <PageHeader
        title="Overview"
        description={loading ? <span className="pg-skeleton mt-1 block h-4 w-72" /> : description}
        actions={fresh || failed ? undefined : addMonitor}
      />
      <p className="sr-only" aria-live="polite">
        {loading ? "" : error && failed ? "Status unavailable" : healthSummary}
      </p>

      {failed ? (
        <div
          role="alert"
          className="pg-panel flex flex-col items-start gap-4 p-5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <h2 className="pg-section-title">We could not load your workspace</h2>
            <p className="mt-1 text-[13.5px]" style={{ color: "var(--p-muted)" }}>
              {error}. Check that the server is reachable, then try again.
            </p>
          </div>
          <button type="button" onClick={retry} className="pg-btn pg-btn--secondary">
            <RotateCw className="h-4 w-4" />
            <span>Try again</span>
          </button>
        </div>
      ) : fresh ? (
        <>
          <section className="pg-panel" aria-label="Get started">
            <EmptyState
              icon={Activity}
              title="Welcome. Add a monitor to fill this wall."
              action={addMonitor}
            >
              Watch a website, an API, a port, a certificate, a game server or a cron job. Each
              monitor shows up here as a tile with its last 24 hours.{" "}
              <ProbeLine workers={extras.workers} />
            </EmptyState>
          </section>
          {extras.workers && extras.workers.length > 0 && <ProbesStrip workers={extras.workers} />}
        </>
      ) : (
        <>
          <div className="ov-top">
            <Tickers
              loading={loading || extras.incidents === null}
              incidents={extras.incidents ?? []}
              incidentsError={extras.incidentsError}
              maintenance={extras.maintenance ?? []}
              byId={byId}
              groupName={groupName}
              now={now}
              onRetry={retry}
            />
            <KpiBlock
              loading={loading}
              counts={counts}
              total={list.length}
              uptime={overview?.overall_uptime_24h ?? null}
              latency={overview?.avg_latency_24h ?? null}
              workers={extras.workers}
              onlineWorkers={overview?.online_workers ?? null}
              totalWorkers={overview?.total_workers ?? null}
            />
          </div>

          {loading ? (
            <WallSkeleton />
          ) : (
            grouped.map((g) => (
              <GroupSection
                key={g.id || "loose"}
                id={g.id || "loose"}
                name={g.name}
                monitors={g.monitors}
                history={history}
                now={now}
                errorFor={(m) =>
                  lastErrors[`${m.id}@${m.status_since}`] ?? incidentCause.get(m.id) ?? null
                }
              />
            ))
          )}

          {extras.workers && extras.workers.length > 0 && <ProbesStrip workers={extras.workers} />}
        </>
      )}
    </div>
  );
}

function ProbeLine({ workers }: { workers: WorkerItem[] | null }) {
  if (!workers) return null;
  const online = workers.filter((w) => w.online).length;
  if (workers.length === 0) {
    return (
      <>
        Checks run on probes; none is connected yet, so add one under{" "}
        <Link to="/workers" className="pg-link">
          Probes
        </Link>
        .
      </>
    );
  }
  return (
    <>
      {online} of {plural(workers.length, "probe")} online and ready to check it.
    </>
  );
}

/* ---------- Tickers: open incidents and active maintenance ---------- */

function incidentState(inc: IncidentItem, monitor: MonitorItem | undefined): UiState {
  const ms = monitor ? uiState(monitor.status, monitor.paused) : null;
  if (ms === "down" || ms === "degraded") return ms;
  return inc.severity === "critical" || inc.severity === "major" ? "down" : "degraded";
}

function Tickers({
  loading,
  incidents,
  incidentsError,
  maintenance,
  byId,
  groupName,
  now,
  onRetry,
}: {
  loading: boolean;
  incidents: IncidentItem[];
  incidentsError: string | null;
  maintenance: MaintenanceItem[];
  byId: Map<string, MonitorItem>;
  groupName: Map<string, string>;
  now: number;
  onRetry: () => void;
}) {
  if (loading) {
    return (
      <section className="pg-panel ov-tickers" aria-label="Open incidents and maintenance" aria-busy="true">
        {Array.from({ length: 3 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton rows
          <div key={i} className="ov-ticker">
            <span className="pg-skeleton h-2.5 w-2.5" />
            <span className="pg-skeleton h-4 w-56 max-w-full" />
            <span className="pg-skeleton h-5 w-20" />
            <span className="pg-skeleton ml-auto h-4 w-12" />
          </div>
        ))}
      </section>
    );
  }

  const active = maintenance.filter(
    (w) => new Date(w.starts_at).getTime() <= now && new Date(w.ends_at).getTime() > now,
  );
  const shown = incidents.slice(0, TICKER_LIMIT);
  const more = incidents.length - shown.length;
  const groupOf = (ids: Array<string | null>) => {
    const names = new Set<string>();
    for (const id of ids) {
      const m = id ? byId.get(id) : undefined;
      if (m) names.add(m.group_id ? (groupName.get(m.group_id) ?? m.name) : m.name);
    }
    return Array.from(names).join(", ");
  };

  return (
    <section className="pg-panel ov-tickers" aria-label="Open incidents and maintenance">
      {incidentsError && (
        <div className="ov-ticker" data-state="down" role="alert">
          <StatusGlyph state="down" />
          <span className="ov-ticker__main">
            <span className="ov-ticker__title">Could not load incidents</span>
            <span className="ov-ticker__where" title={incidentsError}>
              {firstSentence(incidentsError)}
            </span>
          </span>
          <button type="button" onClick={onRetry} className="pg-btn pg-btn--secondary pg-btn--compact ov-ticker__badge">
            <RotateCw className="h-3.5 w-3.5" />
            <span>Try again</span>
          </button>
          <span />
        </div>
      )}
      {shown.map((inc) => {
        const m = inc.monitor_id ? byId.get(inc.monitor_id) : undefined;
        const state = incidentState(inc, m);
        const where = groupOf([inc.monitor_id]);
        return (
          <Link key={inc.id} to="/incidents" className="ov-ticker" data-state={state}>
            <StatusGlyph state={state} />
            <span className="ov-ticker__main">
              <span className="ov-ticker__title" title={inc.title}>
                {inc.title}
              </span>
              {where && <span className="ov-ticker__where">{where}</span>}
            </span>
            <span className="pg-badge ov-ticker__badge" data-state={state}>
              {capitalize(inc.status)}
            </span>
            <span className="ov-ticker__age" title={`Opened ${relativeTime(inc.started_at)}`}>
              open {formatDuration(now - new Date(inc.started_at).getTime())}
            </span>
          </Link>
        );
      })}
      {active.map((w) => {
        const where = groupOf(w.monitor_ids);
        return (
          <Link key={w.id} to="/maintenance" className="ov-ticker" data-state="maintenance">
            <StatusGlyph state="maintenance" />
            <span className="ov-ticker__main">
              <span className="ov-ticker__title" title={w.title}>
                {w.title}
              </span>
              {where && <span className="ov-ticker__where">{where}</span>}
            </span>
            <span className="pg-badge ov-ticker__badge" data-state="maintenance">
              In maintenance
            </span>
            <span className="ov-ticker__age">
              ends in {formatDuration(new Date(w.ends_at).getTime() - now)}
            </span>
          </Link>
        );
      })}
      {more > 0 && (
        <Link to="/incidents" className="ov-ticker">
          <span />
          <span className="ov-ticker__main">
            <span className="ov-ticker__title" style={{ fontWeight: 400 }}>
              {plural(more, "more open incident")}
            </span>
          </span>
          <span />
          <span className="ov-ticker__age">
            <ArrowGlyph size={14} />
          </span>
        </Link>
      )}
      {!incidentsError && shown.length === 0 && active.length === 0 && (
        <div className="ov-ticker flex-1" data-state="up">
          <StatusGlyph state="up" />
          <span className="ov-ticker__main">
            <span className="ov-ticker__title">No open incidents</span>
            <span className="ov-ticker__where">and no maintenance running now</span>
          </span>
          <Link to="/incidents" className="pg-link ov-ticker__badge text-[13px]">
            <span>Incidents</span>
            <ArrowGlyph size={13} />
          </Link>
          <span />
        </div>
      )}
    </section>
  );
}

/* ---------- KPI block ---------- */

function Kpi({
  label,
  loading,
  value,
  unit,
  meta,
}: {
  label: string;
  loading: boolean;
  value: ReactNode;
  unit?: ReactNode;
  meta: ReactNode;
}) {
  return (
    <div className="pg-kpi">
      <span className="pg-kpi__label">{label}</span>
      {loading ? (
        <>
          <span className="pg-skeleton my-1 h-7 w-24" />
          <span className="pg-skeleton h-3.5 w-28" />
        </>
      ) : (
        <>
          <span className="pg-kpi__value">
            {value}
            {unit && <span className="pg-unit">{unit}</span>}
          </span>
          <span className="pg-kpi__meta">{meta}</span>
        </>
      )}
    </div>
  );
}

function KpiBlock({
  loading,
  counts,
  total,
  uptime,
  latency,
  workers,
  onlineWorkers,
  totalWorkers,
}: {
  loading: boolean;
  counts: Record<UiState, number>;
  total: number;
  uptime: number | null;
  latency: number | null;
  workers: WorkerItem[] | null;
  onlineWorkers: number | null;
  totalWorkers: number | null;
}) {
  const online = workers ? workers.filter((w) => w.online).length : onlineWorkers;
  const all = workers ? workers.length : totalWorkers;
  const offline = workers ? workers.filter((w) => !w.online) : [];
  const offlineNames = offline.map((w) => w.region || w.name);
  const offlineText =
    offlineNames.length > 2
      ? `${offlineNames.slice(0, 2).join(", ")} and ${offlineNames.length - 2} more offline`
      : `${offlineNames.join(", ")} offline`;

  return (
    <section className="pg-panel ov-kpis" aria-label="Workspace summary">
      <Kpi
        loading={loading}
        label="Uptime, 24 hours"
        value={uptime != null ? uptime.toFixed(2) : "n/a"}
        unit={uptime != null ? "%" : undefined}
        meta="Across all monitors"
      />
      <Kpi
        loading={loading}
        label="Monitors up"
        value={counts.up}
        unit={` of ${total}`}
        meta={
          counts.down + counts.degraded + counts.paused === 0 ? (
            <StatusText state="up" label="All up" />
          ) : (
            <>
              {counts.down > 0 && <StatusText state="down" label={`${counts.down} down`} />}
              {counts.degraded > 0 && (
                <StatusText state="degraded" label={`${counts.degraded} degraded`} />
              )}
              {counts.paused > 0 && <StatusText state="paused" label={`${counts.paused} paused`} />}
            </>
          )
        }
      />
      <Kpi
        loading={loading}
        label="Average latency"
        value={latency != null ? Math.round(latency) : "n/a"}
        unit={latency != null ? "ms" : undefined}
        meta="24 hours, all regions"
      />
      <Kpi
        loading={loading || online === null}
        label="Probes online"
        value={online ?? 0}
        unit={` of ${all ?? 0}`}
        meta={
          offline.length > 0 ? (
            <Link to="/workers" className="pg-state no-underline" data-state="down" title={offlineNames.join(", ")}>
              <StatusGlyph state="down" />
              <span className="truncate">{offlineText}</span>
            </Link>
          ) : all === 0 ? (
            <Link to="/workers" className="pg-link">
              Add a probe
            </Link>
          ) : online !== null && all !== null && online < all ? (
            <Link to="/workers" className="pg-state no-underline" data-state="down">
              <StatusGlyph state="down" />
              {all - online} offline
            </Link>
          ) : (
            <StatusText state="up" label="All online" />
          )
        }
      />
    </section>
  );
}

/* ---------- Groups of tiles ---------- */

function GroupSection({
  id,
  name,
  monitors,
  history,
  now,
  errorFor,
}: {
  id: string;
  name: string;
  monitors: MonitorItem[];
  history: Map<string, Array<HistorySlot | null>>;
  now: number;
  errorFor: (m: MonitorItem) => string | null;
}) {
  const tally = new Map<UiState, number>();
  const uptimes: number[] = [];
  for (const m of monitors) {
    const s = uiState(m.status, m.paused);
    tally.set(s, (tally.get(s) ?? 0) + 1);
    if (!m.paused && m.uptime_24h != null) uptimes.push(m.uptime_24h);
  }
  const uptime = uptimes.length ? uptimes.reduce((a, b) => a + b, 0) / uptimes.length : null;
  const headingId = `ov-group-${id}`;

  return (
    <section aria-labelledby={headingId}>
      <div className="ov-group__head">
        <h2 id={headingId} className="pg-section-title">
          {name}
        </h2>
        <div className="ov-group__summary">
          {SUMMARY_ORDER.filter((s) => tally.get(s)).map((s) => (
            <StatusText key={s} state={s} label={`${tally.get(s)} ${SUMMARY_WORD[s]}`} />
          ))}
        </div>
        {uptime != null && (
          <span className="ov-group__uptime">
            {formatPct(uptime)} <span className="pg-muted">24h</span>
          </span>
        )}
      </div>
      <ul className="ov-tiles">
        {monitors.map((m) => (
          <li key={m.id} className="contents">
            <Tile m={m} slots={history.get(m.id)} now={now} error={errorFor(m)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Tile({
  m,
  slots,
  now,
  error,
}: {
  m: MonitorItem;
  slots: Array<HistorySlot | null> | undefined;
  now: number;
  error: string | null;
}) {
  const state = uiState(m.status, m.paused);
  const meta = getMonitorTypeMeta(m.monitor_type);
  const fig = monitorFigure(m, now);
  const isLatency =
    state !== "paused" && state !== "down" && m.monitor_type !== "heartbeat" && fig.text !== "";
  const figColor =
    state === "down" ? "var(--st-down)" : state === "degraded" ? "var(--st-warn)" : "var(--p-ink)";

  return (
    <Link to={`/monitors/${m.id}`} className="pg-card-interactive ov-tile" data-state={state}>
      <span className="ov-tile__top">
        <StatusText state={state} />
        <span className="ov-tile__kind" title={meta.label}>
          {meta.shortCode}
        </span>
      </span>
      <span className="ov-tile__name" title={m.name}>
        {m.name}
      </span>
      {state === "down" && error && (
        <span className="ov-tile__error" title={error}>
          {firstSentence(error)}
        </span>
      )}
      <span className="ov-tile__foot">
        <TickStrip slots={slots} latency height={16} />
        <span
          className="ov-tile__fig"
          style={{ color: state === "paused" ? "var(--p-muted)" : figColor }}
        >
          {state === "down" ? (
            <span title={`Down for ${fig.text}`}>
              <span className="sr-only">down for </span>
              {fig.text}
            </span>
          ) : isLatency ? (
            <>
              {fig.text}
              <span className="pg-unit">ms</span>
              <span className="sr-only"> average latency</span>
            </>
          ) : m.monitor_type === "heartbeat" && state !== "paused" ? (
            fig.text === "never" ? (
              "never"
            ) : (
              <>
                {fig.text}
                <span className="pg-unit">ago</span>
              </>
            )
          ) : (
            fig.text
          )}
        </span>
      </span>
    </Link>
  );
}

function WallSkeleton() {
  return (
    <section aria-busy="true" aria-label="Loading monitors">
      <div className="ov-group__head">
        <span className="pg-skeleton h-4 w-32" />
        <span className="pg-skeleton h-3.5 w-40" />
      </div>
      <div className="ov-tiles">
        {Array.from({ length: 10 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton tiles
          <div key={i} className="pg-panel ov-tile">
            <span className="pg-skeleton h-3.5 w-16" />
            <span className="pg-skeleton h-4 w-28" />
            <span className="pg-skeleton mt-auto h-4 w-full" />
          </div>
        ))}
      </div>
    </section>
  );
}

/* ---------- Probes strip ---------- */

function ProbesStrip({ workers }: { workers: WorkerItem[] }) {
  const sorted = [...workers].sort(
    (a, b) => Number(a.online) - Number(b.online) || a.region.localeCompare(b.region),
  );
  const online = workers.filter((w) => w.online).length;
  return (
    <section className="pg-panel overflow-hidden" aria-labelledby="ov-probes-heading">
      <div className="pg-panel__head">
        <h2 id="ov-probes-heading" className="pg-section-title">
          Probes
        </h2>
        <div className="flex items-center gap-4 text-[13px]">
          <span className="pg-muted">
            <span className="pg-num">{online}</span> of{" "}
            <span className="pg-num">{workers.length}</span> online
          </span>
          <Link to="/workers" className="pg-link">
            <span>Manage probes</span>
            <ArrowGlyph size={13} />
          </Link>
        </div>
      </div>
      <ul className="ov-probes">
        {sorted.map((w) => (
          <li
            key={w.id}
            className="ov-probe"
            title={`${w.name}: ${w.active_monitors} ${w.active_monitors === 1 ? "monitor" : "monitors"} assigned`}
          >
            <span className="ov-probe__line">
              <span className="flex min-w-0 items-center gap-2">
                <StatusGlyph state={w.online ? "up" : "down"} />
                <span className="pg-num truncate text-[13px]">{w.region || "No region"}</span>
              </span>
              <span className="pg-state" data-state={w.online ? "up" : "down"}>
                {w.online ? "Online" : "Offline"}
              </span>
            </span>
            <span className="ov-probe__sub">
              <span className="pg-num">{w.name}</span>,{" "}
              {w.last_seen_at ? `seen ${relativeTime(w.last_seen_at)}` : "never connected"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

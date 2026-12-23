import { ArrowRight } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { EmptyState } from "../components/EmptyState";
import { IncidentProgress } from "../components/IncidentStops";
import { KindBullet } from "../components/KindBullet";
import { Section } from "../components/PageHeader";
import { RouteLine, slotState } from "../components/RouteLine";
import { StatusBadge, StatusGlyph, StatusText, type UiState, uiState } from "../components/StatusBadge";
import {
  type HistorySlot,
  type IncidentItem,
  type MaintenanceItem,
  type MonitorDetail,
  type MonitorItem,
  type WorkerItem,
  api,
} from "../lib/api";
import { formatDateTime, formatPct, listNames, plural, shortError, zoneName } from "../lib/format";
import { useMonitorData } from "../lib/monitor-data";
import { type MonitorGroupView, groupMonitors, monitorFigure } from "../lib/monitor-groups";
import { getMonitorTypeMeta } from "../lib/monitor-types";
import { formatDuration, relativeTime } from "../lib/time";
import "../styles/overview.css";

const EVENT_LIMIT = 6;

const STATE_WORD: Record<UiState, string> = {
  down: "down",
  degraded: "degraded",
  maintenance: "in maintenance",
  pending: "pending",
  up: "up",
  paused: "paused",
};
const LOUD: UiState[] = ["down", "degraded", "maintenance", "pending"];

interface Extras {
  incidents: IncidentItem[] | null;
  maintenance: MaintenanceItem[] | null;
  workers: WorkerItem[] | null;
  incidentsError: string | null;
}

export function OverviewPage({ liveTick }: { liveTick: number }) {
  const { monitors, groups, overview, history, historyStart, error, reload } = useMonitorData();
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
        incidents: inc.status === "fulfilled" ? inc.value.filter((i) => !i.resolved_at) : prev.incidents,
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
  const byId = useMemo(() => new Map((monitors ?? []).map((m) => [m.id, m])), [monitors]);
  const grouped = useMemo(() => groupMonitors(monitors ?? [], groups), [monitors, groups]);

  const now = Date.now();
  const causes = new Map<string, string>();
  for (const inc of extras.incidents ?? []) {
    if (inc.monitor_id && inc.cause) causes.set(inc.monitor_id, inc.cause);
  }
  const errorOf = (m: MonitorItem) => lastErrors[`${m.id}@${m.status_since}`] ?? causes.get(m.id) ?? null;

  if (!loading && list.length === 0) {
    return error ? (
      <section className="pg-board" data-tone="down" role="alert">
        <div className="ov-head">
          <div>
            <h1 className="pg-board__title">Overview did not load</h1>
            <p className="ov-lead">{error}. Check that the server is reachable, then try again.</p>
            <button type="button" onClick={retry} className="pg-btn pg-btn--primary mt-6">
              Try again
            </button>
          </div>
        </div>
      </section>
    ) : (
      <FirstRun workers={extras.workers} />
    );
  }

  return (
    <div className="space-y-9">
      <Board
        loading={loading}
        monitors={list}
        byId={byId}
        groupName={new Map(groups.map((g) => [g.id, g.name]))}
        incidents={extras.incidents}
        incidentsError={extras.incidentsError}
        maintenance={extras.maintenance ?? []}
        uptime={overview?.overall_uptime_24h ?? null}
        latency={overview?.avg_latency_24h ?? null}
        online={overview?.online_workers ?? null}
        probes={overview?.total_workers ?? null}
        now={now}
        onRetry={retry}
      />

      <Section
        id="lines-heading"
        title="Last 24 hours"
        aside={
          <Link to="/monitors/new" className="pg-btn pg-btn--primary">
            Add monitor
          </Link>
        }
      >
        <div className="ov-axis" aria-hidden="true">
          <Axis start={historyStart} />
        </div>
        {loading ? (
          <div className="pg-panel p-5" role="status" aria-label="Loading monitors">
            <div className="space-y-5">
              {Array.from({ length: 8 }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton rows
                <div key={i} className="pg-skeleton h-6" />
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {grouped.map((g) => (
              <Group key={g.id || "loose"} group={g} history={history} now={now} errorOf={errorOf} />
            ))}
          </div>
        )}
      </Section>

      <div className="grid gap-9 lg:grid-cols-2 lg:gap-6">
        <Probes workers={extras.workers} />
        <Planned windows={extras.maintenance} byId={byId} now={now} />
      </div>
    </div>
  );
}

function FirstRun({ workers }: { workers: WorkerItem[] | null }) {
  const online = workers?.filter((w) => w.online).length ?? 0;
  return (
    <div className="space-y-9">
      <section className="pg-board" data-tone="pending">
        <div className="ov-head">
          <div>
            <h1 className="pg-board__title">Nothing is watched yet</h1>
            <p className="ov-lead">
              Add a website, an API, a port, a certificate, a game server or a cron job. Its first result shows
              here within a minute.
            </p>
            <Link to="/monitors/new" className="pg-btn pg-btn--primary mt-6">
              Add monitor
            </Link>
          </div>
        </div>
      </section>
      {workers && (
        <Section id="probes-heading" title="Probes">
          <div className="pg-panel">
            {workers.length === 0 ? (
              <EmptyState
                title="No probe is connected"
                action={
                  <Link to="/workers" className="pg-btn pg-btn--secondary">
                    Add probe
                  </Link>
                }
              >
                Checks run on probes, so a monitor stays pending until one connects.
              </EmptyState>
            ) : (
              <p className="px-5 py-4">
                {online} of {plural(workers.length, "probe")} online and ready to check it.
              </p>
            )}
          </div>
        </Section>
      )}
    </div>
  );
}

/* ---------- The board: state now, and everything that needs a reader ---------- */

function Board({
  loading,
  monitors,
  byId,
  groupName,
  incidents,
  incidentsError,
  maintenance,
  uptime,
  latency,
  online,
  probes,
  now,
  onRetry,
}: {
  loading: boolean;
  monitors: MonitorItem[];
  byId: Map<string, MonitorItem>;
  groupName: Map<string, string>;
  incidents: IncidentItem[] | null;
  incidentsError: string | null;
  maintenance: MaintenanceItem[];
  uptime: number | null;
  latency: number | null;
  online: number | null;
  probes: number | null;
  now: number;
  onRetry: () => void;
}) {
  if (loading) {
    return (
      <section className="pg-board" aria-busy="true">
        <h1 className="sr-only">Overview</h1>
        <div className="ov-head" role="status" aria-label="Loading overview">
          <div className="space-y-4">
            <div className="pg-skeleton h-20 w-[min(560px,80vw)]" />
            <div className="pg-skeleton h-5 w-72 max-w-full" />
          </div>
        </div>
      </section>
    );
  }

  const named = (state: UiState) => monitors.filter((m) => uiState(m.status, m.paused) === state).map((m) => m.name);
  const down = named("down");
  const degraded = named("degraded");
  const paused = named("paused").length;
  const up = named("up").length;
  const active = monitors.length - paused;
  const tone: UiState = down.length ? "down" : degraded.length ? "degraded" : "up";
  const title = down.length
    ? `${plural(down.length, "monitor")} down`
    : degraded.length
      ? `${plural(degraded.length, "monitor")} degraded`
      : active === 0
        ? "Every monitor is paused"
        : up === active
          ? `All ${plural(up, "monitor")} up`
          : `${up} of ${active} monitors up`;
  const lead = [
    down.length > 0 && `${listNames(down)} ${down.length === 1 ? "does" : "do"} not answer.`,
    down.length > 0 && degraded.length > 0 && `${listNames(degraded)} ${degraded.length === 1 ? "is" : "are"} degraded.`,
    down.length === 0 && degraded.length > 0 && `${listNames(degraded)}.`,
    (down.length > 0 || degraded.length > 0) && `${up} of ${active} are up.`,
    paused > 0 && `${plural(paused, "monitor")} paused.`,
  ]
    .filter(Boolean)
    .join(" ");

  const where = (ids: Array<string | null>) => {
    const names = new Set<string>();
    for (const id of ids) {
      const m = id ? byId.get(id) : undefined;
      if (m) names.add((m.group_id && groupName.get(m.group_id)) || m.name);
    }
    return [...names].join(", ");
  };
  const running = maintenance.filter(
    (w) => new Date(w.starts_at).getTime() <= now && new Date(w.ends_at).getTime() > now,
  );
  const open = incidents ?? [];
  const shown = open.slice(0, EVENT_LIMIT);

  return (
    <section className="pg-board" data-tone={tone}>
      <div className="ov-head">
        <div className="min-w-0">
          <h1 className="pg-board__title">{title}</h1>
          {lead && <p className="ov-lead">{lead}</p>}
        </div>
        <dl className="ov-figs">
          <Figure label="Uptime, 24h" value={uptime == null ? "n/a" : uptime.toFixed(2)} unit={uptime == null ? "" : "%"} />
          <Figure label="Avg response" value={latency == null ? "n/a" : String(Math.round(latency))} unit={latency == null ? "" : "ms"} />
          <Figure label="Probes online" value={online == null ? "n/a" : String(online)} unit={probes == null ? "" : `of ${probes}`} />
        </dl>
      </div>

      {incidentsError && (
        <div className="ov-event" role="alert">
          <StatusBadge state="down" label="Error" />
          <span className="ov-event__title">Incidents did not load</span>
          <span className="ov-event__progress">{incidentsError}</span>
          <button type="button" onClick={onRetry} className="pg-btn pg-btn--secondary pg-btn--compact ov-event__time">
            Try again
          </button>
        </div>
      )}
      <ul>
        {shown.map((inc) => {
          const m = inc.monitor_id ? byId.get(inc.monitor_id) : undefined;
          const ms = m ? uiState(m.status, m.paused) : null;
          const state: UiState =
            ms === "down" || ms === "degraded" ? ms : inc.severity === "minor" ? "degraded" : "down";
          return (
            <Event
              key={inc.id}
              to={`/incidents?incident=${inc.id}`}
              state={state}
              label={state === "down" ? "Down" : "Degraded"}
              title={inc.title}
              where={where([inc.monitor_id])}
              progress={<IncidentProgress status={inc.status} />}
              time={`open ${formatDuration(now - new Date(inc.started_at).getTime())}`}
            />
          );
        })}
        {running.map((w) => (
          <Event
            key={w.id}
            to="/maintenance"
            state="maintenance"
            label="Maintenance"
            title={w.title}
            where={where(w.monitor_ids)}
            progress="Alerts are muted"
            time={`ends in ${formatDuration(new Date(w.ends_at).getTime() - now)}`}
          />
        ))}
      </ul>
      {open.length > shown.length && (
        <Link to="/incidents" className="ov-event ov-event--quiet">
          {plural(open.length - shown.length, "more open incident")}
          <ArrowRight className="ml-auto h-5 w-5" aria-hidden="true" />
        </Link>
      )}
      {!incidentsError && incidents !== null && open.length === 0 && running.length === 0 && (
        <p className="ov-event ov-event--quiet">
          <StatusGlyph state="up" /> No open incident and no maintenance running.
        </p>
      )}
    </section>
  );
}

function Figure({ label, value, unit }: { label: string; value: string; unit: string }) {
  return (
    <div className="pg-fig flex flex-col-reverse justify-end">
      <dt className="pg-fig__label">{label}</dt>
      <dd className="pg-fig__value">
        {value}
        {unit && <span className="pg-unit">{unit}</span>}
      </dd>
    </div>
  );
}

function Event({
  to,
  state,
  label,
  title,
  where,
  progress,
  time,
}: {
  to: string;
  state: UiState;
  label: string;
  title: string;
  where: string;
  progress: ReactNode;
  time: string;
}) {
  return (
    <li>
      <Link to={to} className="ov-event">
        <StatusBadge state={state} label={label} />
        <span className="ov-event__title">
          {title}
          {where && where !== title && <span className="pg-muted font-normal"> {where}</span>}
        </span>
        <span className="ov-event__progress">{progress}</span>
        <span className="ov-event__time pg-num">{time}</span>
        <ArrowRight className="ov-event__go" aria-hidden="true" />
      </Link>
    </li>
  );
}

/* ---------- The lines: one per monitor, on a shared time axis ---------- */

const hour = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function Axis({ start }: { start: string | null }) {
  if (!start) return <span className="ov-axis__track" />;
  const t0 = new Date(start).getTime();
  // Four hours apart; the last mark makes room for "Now".
  return (
    <>
      <span className="ov-axis__zone">Times in {zoneName()}</span>
      <span className="ov-axis__track">
        {[0, 4, 8, 12, 16].map((h) => (
          <span key={h} style={{ left: `${(h / 24) * 100}%` }}>
            {hour.format(t0 + h * 3600_000)}
          </span>
        ))}
        <span style={{ right: 0 }}>Now</span>
      </span>
    </>
  );
}

function Group({
  group: g,
  history,
  now,
  errorOf,
}: {
  group: MonitorGroupView;
  history: Map<string, Array<HistorySlot | null>>;
  now: number;
  errorOf: (m: MonitorItem) => string | null;
}) {
  const known = g.monitors.map((m) => m.uptime_24h).filter((v): v is number => v != null);
  const avg = known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
  const tally = LOUD.map((s) => [s, g.monitors.filter((m) => uiState(m.status, m.paused) === s).length] as const).filter(
    ([, n]) => n > 0,
  );
  return (
    <section className="pg-panel overflow-hidden" aria-label={g.name}>
      <div className="ov-group">
        <h3>{g.name}</h3>
        {tally.map(([s, n]) => (
          <StatusText key={s} state={s} label={`${n} ${STATE_WORD[s]}`} className="text-[14px]" />
        ))}
        <span className="pg-num pg-muted ml-auto text-[14px]">{avg != null && `${formatPct(avg)} up`}</span>
      </div>
      <ul>
        {g.monitors.map((m) => {
          const state = uiState(m.status, m.paused);
          const fig = monitorFigure(m, now);
          const raw = state === "down" ? errorOf(m) : null;
          const loud = state === "down" || state === "degraded" || state === "maintenance";
          return (
            <li key={m.id}>
              <Link to={`/monitors/${m.id}`} className="ov-line">
                <KindBullet type={m.monitor_type} />
                <span className="ov-line__name">
                  <span className="truncate">{m.name}</span>
                  <span className="ov-line__sub" data-state={raw ? "down" : undefined} title={raw ?? undefined}>
                    {raw ? shortError(raw) : getMonitorTypeMeta(m.monitor_type).label}
                  </span>
                </span>
                <span className="ov-line__route">
                  <RouteLine states={history.get(m.id)?.map(slotState)} end={state} height={22} />
                </span>
                <span className="ov-line__up pg-num">{formatPct(m.uptime_24h)}</span>
                <span className="ov-line__fig pg-num">{fig.text}</span>
                <span className="ov-line__state">
                  {loud ? <StatusBadge state={state} /> : <StatusText state={state} />}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ---------- Probes and planned work ---------- */

function Probes({ workers }: { workers: WorkerItem[] | null }) {
  return (
    <Section
      id="probes-heading"
      title="Probes"
      aside={
        <Link to="/workers" className="pg-link">
          Manage probes
        </Link>
      }
    >
      <div className="pg-panel overflow-hidden">
        {workers === null ? (
          <div className="pg-skeleton m-5 h-24" />
        ) : workers.length === 0 ? (
          <p className="px-5 py-5">No probe is connected, so nothing is checked. Add one to start.</p>
        ) : (
          <ul>
            {workers.map((w) => (
              <li key={w.id} className="ov-side">
                <StatusText
                  state={w.online ? "up" : w.last_seen_at ? "down" : "pending"}
                  label={w.online ? "Online" : w.last_seen_at ? "Offline" : "Never connected"}
                />
                <span className="font-semibold">{w.region}</span>
                <span className="pg-muted min-w-0 truncate">{w.name}</span>
                <span className="pg-muted pg-num ml-auto text-right">
                  {w.online ? plural(w.active_monitors, "monitor") : w.last_seen_at ? `seen ${relativeTime(w.last_seen_at)}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}

function Planned({
  windows,
  byId,
  now,
}: {
  windows: MaintenanceItem[] | null;
  byId: Map<string, MonitorItem>;
  now: number;
}) {
  const next = (windows ?? [])
    .filter((w) => new Date(w.starts_at).getTime() > now)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
    .slice(0, 4);
  return (
    <Section
      id="planned-heading"
      title="Planned maintenance"
      aside={
        <Link to="/maintenance" className="pg-link">
          Schedule maintenance
        </Link>
      }
    >
      <div className="pg-panel overflow-hidden">
        {windows === null ? (
          <div className="pg-skeleton m-5 h-24" />
        ) : next.length === 0 ? (
          <p className="px-5 py-5">Nothing is planned.</p>
        ) : (
          <ul>
            {next.map((w) => {
              const names = w.monitor_ids.map((id) => byId.get(id)?.name).filter((n): n is string => Boolean(n));
              return (
                <li key={w.id} className="ov-side">
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{w.title}</span>
                    <span className="pg-muted block">
                      {names.length ? listNames(names) : "Every monitor"}, for{" "}
                      {formatDuration(new Date(w.ends_at).getTime() - new Date(w.starts_at).getTime())}
                    </span>
                  </span>
                  <span className="pg-num text-right">
                    <span className="block font-semibold">in {formatDuration(new Date(w.starts_at).getTime() - now)}</span>
                    <span className="pg-muted block">{formatDateTime(w.starts_at)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Section>
  );
}

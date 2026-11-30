import { Activity, AlertTriangle, CircleCheck, RotateCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { StatusBadge } from "../components/StatusBadge";
import {
  type IncidentItem,
  type MonitorItem,
  type OverviewStats,
  api,
} from "../lib/api";
import { getMonitorTypeMeta } from "../lib/monitor-types";
import { relativeTime } from "../lib/time";

const LIST_LIMIT = 8;

/** Down first, then degraded, pending, up; paused last. */
const STATUS_RANK: Record<string, number> = {
  down: 0,
  degraded: 1,
  pending: 2,
  maintenance: 3,
  up: 4,
};

function rank(m: MonitorItem) {
  return m.paused ? 9 : (STATUS_RANK[m.status] ?? 5);
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function OverviewPage({ liveTick }: { liveTick: number }) {
  const [stats, setStats] = useState<OverviewStats | null>(null);
  const [monitors, setMonitors] = useState<MonitorItem[]>([]);
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const retry = useCallback(() => setRetryTick((n) => n + 1), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: liveTick and retryTick drive refreshes
  useEffect(() => {
    Promise.all([
      api<OverviewStats>("/api/v1/overview"),
      api<MonitorItem[]>("/api/v1/monitors"),
      api<IncidentItem[]>("/api/v1/incidents"),
    ])
      .then(([s, m, inc]) => {
        setStats(s);
        setMonitors(m);
        setIncidents(inc.filter((i) => !i.resolved_at).slice(0, 5));
        setLoadError(null);
      })
      .catch((err: unknown) => {
        setLoadError(err instanceof Error ? err.message : "Could not load the overview");
      });
  }, [liveTick, retryTick]);

  const loading = stats === null && loadError === null;
  const downCount = stats?.down_monitors ?? 0;
  const degradedCount = stats?.degraded_monitors ?? 0;
  const tone =
    downCount > 0 ? "var(--st-down)" : degradedCount > 0 ? "var(--st-warn)" : "var(--st-up)";
  const healthSummary =
    downCount > 0
      ? `${plural(downCount, "monitor")} reporting down`
      : degradedCount > 0
        ? `${plural(degradedCount, "monitor")} degraded`
        : stats && stats.total_monitors > 0
          ? `All ${plural(stats.up_monitors, "active monitor")} operational`
          : "Ready for your first monitor";

  const attentionMonitors = monitors
    .filter((m) => !m.paused && (m.status === "down" || m.status === "degraded"))
    .sort((a, b) => rank(a) - rank(b));
  const sortedMonitors = [...monitors].sort((a, b) => rank(a) - rank(b));
  const fresh = stats !== null && monitors.length === 0;

  const addMonitor = (
    <Link to="/monitors/new" className="pg-btn pg-btn--primary">
      <span>Add monitor</span>
      <ArrowGlyph />
    </Link>
  );

  return (
    <div className="pg-enter space-y-6">
      <PageHeader
        eyebrow={
          loading ? (
            <div className="pg-skeleton h-4 w-48" />
          ) : (
            <p
              className="flex items-center gap-2 font-mono text-[13px]"
              style={{ color: loadError ? "var(--p-muted)" : tone }}
              aria-live="polite"
            >
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: loadError ? "var(--p-muted)" : tone }}
                aria-hidden="true"
              />
              {loadError ? "Status unavailable" : healthSummary}
            </p>
          )
        }
        title="Overview"
        actions={addMonitor}
      />

      {loadError && stats === null ? (
        <div
          role="alert"
          className="pg-panel flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <h2 className="pg-section-title">We could not load your workspace</h2>
            <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
              {loadError}. Check that the server is reachable, then try again.
            </p>
          </div>
          <button type="button" onClick={retry} className="pg-btn pg-btn--secondary">
            <RotateCw className="h-4 w-4" />
            <span>Try again</span>
          </button>
        </div>
      ) : (
        <>
          <KpiStrip stats={stats} loading={loading} />

          {fresh ? (
            <section className="pg-panel" aria-label="Get started">
              <EmptyState
                icon={Activity}
                title="No monitors yet"
                action={
                  <Link to="/monitors/new" className="pg-btn pg-btn--secondary">
                    <span>Create your first monitor</span>
                    <ArrowGlyph />
                  </Link>
                }
              >
                Pick one of 17 check types: HTTP, keyword and JSON assertions, multi-step
                synthetics, TCP, DNS, gRPC, TLS and domain expiry, game servers or a heartbeat
                for cron jobs. Probes start checking as soon as you save.
              </EmptyState>
            </section>
          ) : (
            <>
              <AttentionPanel
                loading={loading}
                incidents={incidents}
                monitors={attentionMonitors}
              />
              <MonitorList loading={loading} monitors={sortedMonitors} />
            </>
          )}
        </>
      )}
    </div>
  );
}

function KpiCell({
  label,
  value,
  unit,
  foot,
  loading,
}: {
  label: string;
  value: ReactNode;
  unit?: ReactNode;
  foot: ReactNode;
  loading: boolean;
}) {
  return (
    <div className="min-w-0 p-4 sm:p-5" style={{ backgroundColor: "var(--p-surface)" }}>
      <div className="text-[13px] font-medium" style={{ color: "var(--p-muted)" }}>
        {label}
      </div>
      {loading ? (
        <>
          <div className="pg-skeleton mt-3 h-8 w-24" />
          <div className="pg-skeleton mt-3 h-4 w-32" />
        </>
      ) : (
        <>
          <div className="mt-2.5 flex items-baseline gap-2 font-mono tabular-nums">
            <span className="text-[24px] font-medium leading-none tracking-[-0.03em] sm:text-[30px]">
              {value}
            </span>
            {unit && (
              <span className="text-[14px]" style={{ color: "var(--p-muted)" }}>
                {unit}
              </span>
            )}
          </div>
          <div className="mt-3 text-[13px]" style={{ color: "var(--p-muted)" }}>
            {foot}
          </div>
        </>
      )}
    </div>
  );
}

function KpiStrip({ stats, loading }: { stats: OverviewStats | null; loading: boolean }) {
  const down = stats?.down_monitors ?? 0;
  const degraded = stats?.degraded_monitors ?? 0;
  const offlineProbes = Math.max(0, (stats?.total_workers ?? 0) - (stats?.online_workers ?? 0));
  return (
    <section
      aria-label="Workspace summary"
      className="pg-panel grid grid-cols-2 gap-px overflow-hidden lg:grid-cols-4"
      style={{ backgroundColor: "var(--p-line)" }}
    >
      <KpiCell
        loading={loading}
        label="Monitors online"
        value={stats?.up_monitors ?? 0}
        unit={`of ${stats?.total_monitors ?? 0}`}
        foot={
          <span className="flex flex-wrap gap-x-3 gap-y-1 font-mono tabular-nums">
            <span style={{ color: degraded > 0 ? "var(--st-warn)" : undefined }}>
              {degraded} degraded
            </span>
            <span style={{ color: down > 0 ? "var(--st-down)" : undefined }}>{down} down</span>
            {(stats?.paused_monitors ?? 0) > 0 && <span>{stats?.paused_monitors} paused</span>}
          </span>
        }
      />
      <KpiCell
        loading={loading}
        label="Uptime, last 24 hours"
        value={
          stats?.overall_uptime_24h != null ? `${stats.overall_uptime_24h.toFixed(2)}%` : "n/a"
        }
        foot="Across every active monitor"
      />
      <KpiCell
        loading={loading}
        label="Average latency, 24 hours"
        value={stats?.avg_latency_24h != null ? Math.round(stats.avg_latency_24h) : "n/a"}
        unit={stats?.avg_latency_24h != null ? "ms" : undefined}
        foot="Across all active regions"
      />
      <KpiCell
        loading={loading}
        label="Probes connected"
        value={stats?.online_workers ?? 0}
        unit={`of ${stats?.total_workers ?? 0}`}
        foot={
          <Link
            to="/workers"
            className="font-mono tabular-nums no-underline hover:underline"
            style={{ color: offlineProbes > 0 ? "var(--st-warn)" : "var(--p-muted)" }}
          >
            {offlineProbes > 0 ? `${offlineProbes} offline` : "All probes online"}
          </Link>
        }
      />
    </section>
  );
}

function AttentionPanel({
  loading,
  incidents,
  monitors,
}: {
  loading: boolean;
  incidents: IncidentItem[];
  monitors: MonitorItem[];
}) {
  if (loading) {
    return (
      <section className="pg-panel p-5" aria-busy="true" aria-label="Needs attention">
        <div className="pg-skeleton h-5 w-40" />
        <div className="pg-skeleton mt-4 h-4 w-full max-w-md" />
        <div className="pg-skeleton mt-3 h-4 w-full max-w-sm" />
      </section>
    );
  }

  const count = incidents.length + monitors.length;
  if (count === 0) {
    return (
      <section
        aria-label="Needs attention"
        className="pg-panel flex items-center gap-3 px-5 py-4"
      >
        <CircleCheck className="h-5 w-5 shrink-0" style={{ color: "var(--st-up)" }} />
        <p className="text-[15px]">
          Nothing needs attention.{" "}
          <span style={{ color: "var(--p-muted)" }}>
            No open incidents and no monitor is down or degraded.
          </span>
        </p>
      </section>
    );
  }

  return (
    <section
      aria-labelledby="attention-heading"
      className="overflow-hidden rounded-[var(--r-lg)] border"
      style={{ borderColor: "var(--st-down-line)", backgroundColor: "var(--p-surface)" }}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5"
        style={{ borderColor: "var(--st-down-line)", backgroundColor: "var(--st-down-bg)" }}
      >
        <h2
          id="attention-heading"
          className="pg-section-title flex items-center gap-2"
          style={{ color: "var(--st-down)" }}
        >
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          Needs attention
          <span className="font-mono text-[13px] tabular-nums">({count})</span>
        </h2>
        <Link to="/incidents" className="pg-link text-[14px]">
          <span>View all incidents</span>
          <ArrowGlyph size={14} />
        </Link>
      </div>

      <ul className="divide-y" style={{ borderColor: "var(--p-line)" }}>
        {incidents.map((inc) => (
          <li key={inc.id} style={{ borderColor: "var(--p-line)" }}>
            <Link
              to="/incidents"
              className="pg-row-link flex-col gap-1 px-5 py-3.5 no-underline sm:flex-row sm:items-center sm:justify-between sm:gap-4"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="pg-chip">Incident</span>
                  <span className="text-[15px] font-medium" style={{ color: "var(--p-ink)" }}>
                    {inc.title}
                  </span>
                </div>
                {inc.cause && (
                  <p
                    className="mt-1 line-clamp-2 text-[14px] sm:truncate"
                    style={{ color: "var(--p-muted)" }}
                  >
                    {inc.cause}
                  </p>
                )}
              </div>
              <div
                className="flex shrink-0 items-center gap-3 font-mono text-[13px]"
                style={{ color: "var(--p-muted)" }}
              >
                <span>Opened {relativeTime(inc.started_at)}</span>
                <span
                  className="rounded-[var(--r-sm)] border px-2 py-0.5 capitalize"
                  style={{ color: "var(--st-down)", borderColor: "var(--st-down-line)" }}
                >
                  {inc.status}
                </span>
              </div>
            </Link>
          </li>
        ))}
        {monitors.map((m) => (
          <li key={m.id} style={{ borderColor: "var(--p-line)" }}>
            <Link
              to={`/monitors/${m.id}`}
              className="pg-row-link items-center justify-between gap-4 px-5 py-3.5 no-underline"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="pg-chip">{getMonitorTypeMeta(m.monitor_type).shortCode}</span>
                  <span className="text-[15px] font-medium" style={{ color: "var(--p-ink)" }}>
                    {m.name}
                  </span>
                </div>
                <p className="mt-1 font-mono text-[13px]" style={{ color: "var(--p-muted)" }}>
                  Changed {relativeTime(m.status_since)},{" "}
                  {m.uptime_24h != null ? `${m.uptime_24h.toFixed(2)}%` : "n/a"} up in 24h
                </p>
              </div>
              <StatusBadge status={m.status} paused={m.paused} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function MonitorList({ loading, monitors }: { loading: boolean; monitors: MonitorItem[] }) {
  const shown = monitors.slice(0, LIST_LIMIT);
  return (
    <section aria-labelledby="overview-monitors-heading" className="pg-panel overflow-hidden">
      <div
        className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4"
        style={{ borderColor: "var(--p-line)" }}
      >
        <div>
          <h2 id="overview-monitors-heading" className="pg-section-title">
            Monitors
          </h2>
          {!loading && (
            <p className="mt-0.5 text-[13px]" style={{ color: "var(--p-muted)" }}>
              {monitors.length > LIST_LIMIT
                ? `${LIST_LIMIT} of ${monitors.length}, most urgent first`
                : "Most urgent first"}
            </p>
          )}
        </div>
        <Link to="/monitors" className="pg-link text-[14px]">
          <span>View all monitors</span>
          <ArrowGlyph size={14} />
        </Link>
      </div>

      <div
        className="hidden grid-cols-[minmax(0,1fr)_88px_100px_92px_128px] items-center gap-4 border-b px-5 py-2.5 text-[13px] font-medium md:grid"
        style={{ borderColor: "var(--p-line)", color: "var(--p-muted)" }}
        aria-hidden="true"
      >
        <span>Name</span>
        <span>Type</span>
        <span className="text-right">24h uptime</span>
        <span className="text-right">Latency</span>
        <span className="text-right">Status</span>
      </div>

      {loading ? (
        <div className="divide-y" style={{ borderColor: "var(--p-line)" }} aria-busy="true">
          {Array.from({ length: 5 }, (_, i) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton rows
              key={i}
              className="flex items-center justify-between gap-4 px-5 py-4"
              style={{ borderColor: "var(--p-line)" }}
            >
              <div className="pg-skeleton h-4 w-40" />
              <div className="pg-skeleton h-6 w-24" />
            </div>
          ))}
        </div>
      ) : (
        <ul className="divide-y" style={{ borderColor: "var(--p-line)" }}>
          {shown.map((m) => {
            const meta = getMonitorTypeMeta(m.monitor_type);
            return (
              <li key={m.id} style={{ borderColor: "var(--p-line)" }}>
                <Link
                  to={`/monitors/${m.id}`}
                  className="pg-row-link flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3 no-underline md:grid md:grid-cols-[minmax(0,1fr)_88px_100px_92px_128px]"
                >
                  <span
                    className="min-w-0 truncate text-[15px] font-medium"
                    style={{ color: "var(--p-ink)" }}
                  >
                    {m.name}
                  </span>
                  <span className="hidden md:block">
                    <span className="pg-chip" title={meta.label}>
                      {meta.shortCode}
                    </span>
                  </span>
                  <span className="order-last flex w-full items-center gap-4 font-mono text-[13px] tabular-nums md:contents md:text-[14px]">
                    <span className="md:hidden" style={{ color: "var(--p-muted)" }}>
                      {meta.shortCode}
                    </span>
                    <span className="md:text-right" style={{ color: "var(--p-ink)" }}>
                      {m.uptime_24h != null ? `${m.uptime_24h.toFixed(2)}%` : "n/a"}
                      <span className="sr-only"> uptime in 24 hours</span>
                    </span>
                    <span className="md:text-right" style={{ color: "var(--p-ink)" }}>
                      {m.avg_latency_24h != null ? `${Math.round(m.avg_latency_24h)} ms` : "n/a"}
                      <span className="sr-only"> average latency</span>
                    </span>
                  </span>
                  <span className="md:flex md:justify-end">
                    <StatusBadge status={m.status} paused={m.paused} />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

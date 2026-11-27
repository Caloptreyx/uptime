import { AlertTriangle } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { StatusBadge } from "../components/StatusBadge";
import {
  type IncidentItem,
  type MonitorItem,
  type OverviewStats,
  api,
} from "../lib/api";
import { getMonitorTypeMeta } from "../lib/monitor-types";

export function OverviewPage({ liveTick }: { liveTick: number }) {
  const [stats, setStats] = useState<OverviewStats | null>(null);
  const [monitors, setMonitors] = useState<MonitorItem[]>([]);
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);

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
      })
      .catch(() => {});
  }, [liveTick]);

  const downCount = stats?.down_monitors ?? 0;
  const degradedCount = stats?.degraded_monitors ?? 0;
  const healthSummary =
    downCount > 0
      ? `${downCount} monitor${downCount === 1 ? "" : "s"} reporting down`
      : degradedCount > 0
        ? `${degradedCount} monitor${degradedCount === 1 ? "" : "s"} degraded`
        : stats && stats.total_monitors > 0
          ? `All ${stats.up_monitors} active monitor${stats.up_monitors === 1 ? "" : "s"} operational`
          : "Ready for your first monitor";

  return (
    <div className="pg-enter space-y-7">
      {/* Page header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div
            className="mb-1.5 flex items-center gap-2 font-mono text-[13px]"
            style={{
              color:
                downCount > 0
                  ? "var(--st-down)"
                  : degradedCount > 0
                    ? "var(--st-warn)"
                    : "var(--p-accent)",
            }}
          >
            <span
              className="h-2 w-2 rounded-full"
              style={{
                backgroundColor:
                  downCount > 0
                    ? "var(--st-down)"
                    : degradedCount > 0
                      ? "var(--st-warn)"
                      : "var(--p-accent)",
              }}
              aria-hidden="true"
            />
            {healthSummary}
          </div>
          <h1 className="text-[28px] leading-[1.1] sm:text-[34px]">Overview</h1>
        </div>
        <Link to="/monitors/new" className="pg-btn pg-btn--primary">
          <span>Add monitor</span>
          <ArrowGlyph />
        </Link>
      </div>

      {/* Unified hairline-divided KPI ledger */}
      <section
        aria-label="Workspace telemetry summary"
        className="pg-panel grid grid-cols-1 overflow-hidden sm:grid-cols-2 lg:grid-cols-4"
      >
        <div
          className="border-b p-5 sm:border-r lg:border-b-0"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div
            className="text-[13px] font-medium"
            style={{ color: "var(--p-muted)" }}
          >
            Monitors online
          </div>
          <div className="mt-2.5 flex items-baseline gap-2 font-mono tabular-nums">
            <span className="text-[32px] font-medium leading-none tracking-[-0.03em]">
              {stats?.up_monitors ?? 0}
            </span>
            <span
              className="text-[14px]"
              style={{ color: "var(--p-muted)" }}
            >
              / {stats?.total_monitors ?? 0}
            </span>
          </div>
          <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[13px]">
            <span style={{ color: "var(--st-warn)" }}>
              {degradedCount} degraded
            </span>
            <span style={{ color: "var(--st-down)" }}>{downCount} down</span>
          </div>
        </div>

        <div
          className="border-b p-5 lg:border-b-0 lg:border-r"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div
            className="text-[13px] font-medium"
            style={{ color: "var(--p-muted)" }}
          >
            24h global uptime
          </div>
          <div className="mt-2.5 font-mono text-[32px] font-medium leading-none tracking-[-0.03em] tabular-nums">
            {stats?.overall_uptime_24h != null
              ? `${stats.overall_uptime_24h.toFixed(2)}%`
              : "—"}
          </div>
          <div
            className="mt-3 text-[13px]"
            style={{ color: "var(--p-muted)" }}
          >
            TimescaleDB rolling aggregate
          </div>
        </div>

        <div
          className="border-b p-5 sm:border-b-0 sm:border-r"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div
            className="text-[13px] font-medium"
            style={{ color: "var(--p-muted)" }}
          >
            Average latency (24h)
          </div>
          <div className="mt-2.5 font-mono text-[32px] font-medium leading-none tracking-[-0.03em] tabular-nums">
            {stats?.avg_latency_24h != null
              ? `${Math.round(stats.avg_latency_24h)} ms`
              : "—"}
          </div>
          <div
            className="mt-3 text-[13px]"
            style={{ color: "var(--p-muted)" }}
          >
            Across all active regions
          </div>
        </div>

        <div className="p-5">
          <div
            className="text-[13px] font-medium"
            style={{ color: "var(--p-muted)" }}
          >
            Probe fleet
          </div>
          <div className="mt-2.5 flex items-baseline gap-2 font-mono tabular-nums">
            <span className="text-[32px] font-medium leading-none tracking-[-0.03em]">
              {stats?.online_workers ?? 0}
            </span>
            <span
              className="text-[14px]"
              style={{ color: "var(--p-muted)" }}
            >
              / {stats?.total_workers ?? 0} connected
            </span>
          </div>
          <div
            className="mt-3 font-mono text-[13px]"
            style={{
              color:
                (stats?.open_incidents ?? 0) > 0
                  ? "var(--st-down)"
                  : "var(--p-muted)",
            }}
          >
            {stats?.open_incidents ?? 0} open incident
            {(stats?.open_incidents ?? 0) === 1 ? "" : "s"}
          </div>
        </div>
      </section>

      {/* Active Incidents Alert Strip */}
      {incidents.length > 0 && (
        <section
          aria-labelledby="active-incidents-heading"
          className="overflow-hidden rounded-[8px] border"
          style={{
            borderColor: "var(--st-down-line)",
            backgroundColor: "var(--st-down-bg)",
          }}
        >
          <div
            className="flex items-center justify-between border-b px-5 py-3.5"
            style={{ borderColor: "var(--st-down-line)" }}
          >
            <h2
              id="active-incidents-heading"
              className="flex items-center gap-2 text-[15px] font-medium"
              style={{ color: "var(--st-down)" }}
            >
              <AlertTriangle className="h-4 w-4" />
              Active incidents ({incidents.length})
            </h2>
            <Link to="/incidents" className="pg-link text-[13px]">
              <span>View all incidents</span>
              <ArrowGlyph size={14} />
            </Link>
          </div>
          <div
            className="divide-y"
            style={{ borderColor: "var(--st-down-line)" }}
          >
            {incidents.map((inc) => (
              <Link
                key={inc.id}
                to="/incidents"
                className="pg-row-link items-center justify-between gap-4 px-5 py-3.5 no-underline"
              >
                <div className="min-w-0">
                  <div
                    className="truncate text-[15px] font-medium"
                    style={{ color: "var(--p-ink)" }}
                  >
                    {inc.title}
                  </div>
                  {inc.cause && (
                    <div
                      className="mt-0.5 truncate text-[13px]"
                      style={{ color: "var(--p-muted)" }}
                    >
                      {inc.cause}
                    </div>
                  )}
                </div>
                <span
                  className="shrink-0 rounded-[4px] border px-2.5 py-1 font-mono text-[12px] capitalize"
                  style={{
                    color: "var(--st-down)",
                    borderColor: "var(--st-down-line)",
                  }}
                >
                  {inc.status}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Monitor Ledger */}
      <section aria-labelledby="monitors-ledger-heading" className="pg-panel overflow-hidden">
        <div
          className="flex items-center justify-between border-b px-5 py-4"
          style={{ borderColor: "var(--p-line)" }}
        >
          <h2
            id="monitors-ledger-heading"
            className="text-[17px] font-medium"
          >
            Monitors
          </h2>
          <Link to="/monitors" className="pg-link text-[13px]">
            <span>Manage all</span>
            <ArrowGlyph size={14} />
          </Link>
        </div>

        {monitors.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p
              className="mx-auto max-w-[46ch] text-[15px]"
              style={{ color: "var(--p-muted)" }}
            >
              No monitors configured yet. Add an HTTP, multi-step synthetic,
              game server, gRPC, DNS, TLS, RDAP, or heartbeat check to begin.
            </p>
            <Link to="/monitors/new" className="pg-btn pg-btn--primary mt-5">
              <span>Add first monitor</span>
              <ArrowGlyph />
            </Link>
          </div>
        ) : (
          <>
            <div
              className="hidden grid-cols-[minmax(0,1fr)_110px_100px_130px] items-center gap-4 border-b px-5 py-2.5 text-[13px] font-medium md:grid"
              style={{
                borderColor: "var(--p-line)",
                color: "var(--p-muted)",
              }}
            >
              <span>Target</span>
              <span className="text-right">24h uptime</span>
              <span className="text-right">Latency</span>
              <span className="text-right">Status</span>
            </div>
            <div
              className="divide-y"
              style={{ borderColor: "var(--p-line)" }}
            >
              {monitors.slice(0, 10).map((m) => {
                const meta = getMonitorTypeMeta(m.monitor_type);
                return (
                  <Link
                    key={m.id}
                    to={`/monitors/${m.id}`}
                    className="pg-row-link flex-col gap-3 px-5 py-3.5 no-underline md:grid md:grid-cols-[minmax(0,1fr)_110px_100px_130px] md:items-center md:gap-4"
                    style={{ borderColor: "var(--p-line)" }}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span
                          className="truncate text-[15px] font-medium"
                          style={{ color: "var(--p-ink)" }}
                        >
                          {m.name}
                        </span>
                        <span className="pg-chip">{meta.shortCode}</span>
                      </div>
                      <div
                        className="mt-0.5 font-mono text-[12px]"
                        style={{ color: "var(--p-muted)" }}
                      >
                        Every {m.interval_secs}s · Quorum {m.quorum_min_regions}{" "}
                        region{m.quorum_min_regions === 1 ? "" : "s"}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-4 md:contents">
                      <div className="font-mono text-[14px] tabular-nums md:text-right">
                        <span style={{ color: "var(--p-ink)" }}>
                          {m.uptime_24h != null
                            ? `${m.uptime_24h.toFixed(2)}%`
                            : "—"}
                        </span>
                        <span
                          className="ml-1.5 text-[12px] md:hidden"
                          style={{ color: "var(--p-muted)" }}
                        >
                          24h
                        </span>
                      </div>
                      <div className="font-mono text-[14px] tabular-nums md:text-right">
                        <span style={{ color: "var(--p-ink)" }}>
                          {m.avg_latency_24h != null
                            ? `${Math.round(m.avg_latency_24h)} ms`
                            : "—"}
                        </span>
                      </div>
                      <div className="md:flex md:justify-end">
                        <StatusBadge status={m.status} paused={m.paused} />
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

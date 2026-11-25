import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Clock,
  Plus,
  Server,
  TrendingUp,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Overview</h1>
          <p className="text-sm text-slate-400">
            Real-time health across your distributed probes, game servers, APIs, and heartbeats.
          </p>
        </div>
        <Link
          to="/monitors/new"
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" />
          New Monitor
        </Link>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Monitors Online</span>
            <Activity className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-3xl font-bold text-white">
              {stats?.up_monitors ?? 0}
            </span>
            <span className="text-sm text-slate-500">/ {stats?.total_monitors ?? 0}</span>
          </div>
          <div className="mt-2 flex gap-3 text-xs">
            <span className="text-amber-400">{stats?.degraded_monitors ?? 0} degraded</span>
            <span className="text-rose-400">{stats?.down_monitors ?? 0} down</span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>24h Global Uptime</span>
            <TrendingUp className="h-4 w-4 text-sky-400" />
          </div>
          <div className="mt-2 text-3xl font-bold text-white">
            {stats?.overall_uptime_24h != null
              ? `${stats.overall_uptime_24h.toFixed(2)}%`
              : "—"}
          </div>
          <div className="mt-2 text-xs text-slate-400">
            TimescaleDB live aggregation
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Avg Latency (24h)</span>
            <Clock className="h-4 w-4 text-indigo-400" />
          </div>
          <div className="mt-2 text-3xl font-bold text-white">
            {stats?.avg_latency_24h != null
              ? `${Math.round(stats.avg_latency_24h)} ms`
              : "—"}
          </div>
          <div className="mt-2 text-xs text-slate-400">Across all active probes</div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Probe Fleet & Incidents</span>
            <Server className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-3xl font-bold text-white">
              {stats?.online_workers ?? 0}
            </span>
            <span className="text-sm text-slate-500">
              / {stats?.total_workers ?? 0} probes online
            </span>
          </div>
          <div className="mt-2 text-xs text-rose-400">
            {stats?.open_incidents ?? 0} active incident(s)
          </div>
        </div>
      </div>

      {/* Active Incidents Banner */}
      {incidents.length > 0 && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-5">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-rose-300">
              <AlertTriangle className="h-4 w-4" />
              Active Incidents ({incidents.length})
            </div>
            <Link to="/incidents" className="text-xs text-rose-300 hover:underline">
              View all →
            </Link>
          </div>
          <div className="space-y-2">
            {incidents.map((inc) => (
              <div
                key={inc.id}
                className="flex items-center justify-between rounded-lg border border-rose-500/20 bg-slate-950/60 px-4 py-2.5 text-sm"
              >
                <div>
                  <div className="font-medium text-white">{inc.title}</div>
                  {inc.cause && (
                    <div className="text-xs text-slate-400">{inc.cause}</div>
                  )}
                </div>
                <span className="rounded-full bg-rose-500/20 px-2.5 py-0.5 text-xs uppercase text-rose-300">
                  {inc.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Monitors Grid */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/40">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <h2 className="text-sm font-semibold text-white">Monitors</h2>
          <Link
            to="/monitors"
            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 hover:underline"
          >
            Manage all <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
        {monitors.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm text-slate-400">
              No monitors yet. Create an HTTP, Synthetic, Game Server, gRPC, TLS, RDAP, or Heartbeat monitor to get started.
            </p>
            <Link
              to="/monitors/new"
              className="mt-4 inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              <Plus className="h-3.5 w-3.5" /> Create your first monitor
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80">
            {monitors.slice(0, 10).map((m) => {
              const meta = getMonitorTypeMeta(m.monitor_type);
              return (
                <Link
                  key={m.id}
                  to={`/monitors/${m.id}`}
                  className="flex items-center justify-between gap-4 px-5 py-3.5 transition hover:bg-slate-900/70"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2.5">
                      <span className="truncate font-medium text-white">{m.name}</span>
                      <span
                        className={`rounded border px-2 py-0.5 text-[10px] font-medium ${meta.badgeColor}`}
                      >
                        {meta.label}
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500">
                      Every {m.interval_secs}s · Quorum {m.quorum_min_regions} region(s)
                    </div>
                  </div>
                  <div className="flex items-center gap-6">
                    <div className="text-right">
                      <div className="text-xs font-semibold text-slate-200">
                        {m.uptime_24h != null ? `${m.uptime_24h.toFixed(2)}%` : "—"}
                      </div>
                      <div className="text-[11px] text-slate-500">24h uptime</div>
                    </div>
                    <div className="w-16 text-right">
                      <div className="text-xs font-semibold text-slate-200">
                        {m.avg_latency_24h != null
                          ? `${Math.round(m.avg_latency_24h)} ms`
                          : "—"}
                      </div>
                      <div className="text-[11px] text-slate-500">latency</div>
                    </div>
                    <StatusBadge status={m.status} paused={m.paused} />
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

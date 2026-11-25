import { Pause, Play, Plus, RefreshCw, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { StatusBadge } from "../components/StatusBadge";
import { type MonitorItem, api } from "../lib/api";
import { getMonitorTypeMeta } from "../lib/monitor-types";

const CATEGORIES = [
  "All",
  "Web & Synthetic",
  "Network & Protocol",
  "Game Servers",
  "Security & Push",
] as const;

export function MonitorsPage({ liveTick }: { liveTick: number }) {
  const [monitors, setMonitors] = useState<MonitorItem[]>([]);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<string>("All");

  const load = () => {
    api<MonitorItem[]>("/api/v1/monitors").then(setMonitors).catch(() => {});
  };

  useEffect(load, [liveTick]);

  const togglePause = async (e: React.MouseEvent, m: MonitorItem) => {
    e.preventDefault();
    await api(`/api/v1/monitors/${m.id}`, {
      method: "PATCH",
      body: JSON.stringify({ paused: !m.paused }),
    });
    load();
  };

  const triggerNow = async (e: React.MouseEvent, m: MonitorItem) => {
    e.preventDefault();
    await api(`/api/v1/monitors/${m.id}/trigger`, { method: "POST" });
  };

  const filtered = monitors.filter((m) => {
    const meta = getMonitorTypeMeta(m.monitor_type);
    if (category !== "All" && meta.category !== category) return false;
    if (
      search.trim() &&
      !m.name.toLowerCase().includes(search.toLowerCase()) &&
      !meta.label.toLowerCase().includes(search.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Monitors</h1>
          <p className="text-sm text-slate-400">
            16 monitor types: HTTP, Multi-Step Synthetic, Game Servers, gRPC, DNS, UDP, TLS/RDAP & Heartbeats.
          </p>
        </div>
        <Link
          to="/monitors/new"
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" />
          New Monitor
        </Link>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                category === cat
                  ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/30"
                  : "bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter monitors..."
            className="rounded-lg border border-slate-800 bg-slate-900 py-1.5 pl-9 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/40">
        {filtered.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-400">
            No matching monitors found.
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80">
            {filtered.map((m) => {
              const meta = getMonitorTypeMeta(m.monitor_type);
              return (
                <Link
                  key={m.id}
                  to={`/monitors/${m.id}`}
                  className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 transition hover:bg-slate-900/80"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2.5">
                      <span className="truncate font-semibold text-white">{m.name}</span>
                      <span
                        className={`rounded border px-2 py-0.5 text-[10px] font-medium ${meta.badgeColor}`}
                      >
                        {meta.label}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-3 text-xs text-slate-500">
                      <span>Interval: {m.interval_secs}s</span>
                      <span>
                        Regions:{" "}
                        {m.assigned_regions.length > 0
                          ? m.assigned_regions.join(", ")
                          : "All regions"}
                      </span>
                      {m.tags.length > 0 && <span>Tags: {m.tags.join(", ")}</span>}
                    </div>
                  </div>

                  <div className="flex items-center gap-5">
                    <div className="text-right">
                      <div className="text-xs font-semibold text-slate-200">
                        {m.uptime_24h != null ? `${m.uptime_24h.toFixed(2)}%` : "—"}
                      </div>
                      <div className="text-[11px] text-slate-500">24h</div>
                    </div>
                    <div className="w-16 text-right">
                      <div className="text-xs font-semibold text-slate-200">
                        {m.avg_latency_24h != null
                          ? `${Math.round(m.avg_latency_24h)} ms`
                          : "—"}
                      </div>
                      <div className="text-[11px] text-slate-500">avg</div>
                    </div>
                    <StatusBadge status={m.status} paused={m.paused} />
                    <div className="flex items-center gap-1">
                      {m.monitor_type !== "heartbeat" && (
                        <button
                          type="button"
                          onClick={(e) => triggerNow(e, m)}
                          title="Run check now"
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-emerald-300"
                        >
                          <RefreshCw className="h-4 w-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => togglePause(e, m)}
                        title={m.paused ? "Resume" : "Pause"}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-amber-300"
                      >
                        {m.paused ? (
                          <Play className="h-4 w-4" />
                        ) : (
                          <Pause className="h-4 w-4" />
                        )}
                      </button>
                    </div>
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

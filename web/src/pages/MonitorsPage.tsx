import { Pause, Play, RefreshCw, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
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
    <div className="pg-enter space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-[1.1] sm:text-[34px]">Monitors</h1>
          <p
            className="mt-1.5 text-[15px]"
            style={{ color: "var(--p-muted)" }}
          >
            16 native protocols across web, synthetic workflows, networks, game
            servers, and heartbeats.
          </p>
        </div>
        <Link to="/monitors/new" className="pg-btn pg-btn--primary">
          <span>Add monitor</span>
          <ArrowGlyph />
        </Link>
      </div>

      {/* Category filter bar + search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex flex-wrap gap-1.5"
          role="tablist"
          aria-label="Monitor categories"
        >
          {CATEGORIES.map((cat) => {
            const active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setCategory(cat)}
                className="min-h-[38px] rounded-[4px] border px-3.5 text-[13px] font-medium transition"
                style={{
                  backgroundColor: active ? "var(--p-active)" : "var(--p-surface)",
                  borderColor: active ? "var(--st-up-line)" : "var(--p-line)",
                  color: active ? "var(--p-accent)" : "var(--p-muted)",
                }}
              >
                {cat}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-64">
          <label htmlFor="monitor-search" className="sr-only">
            Filter monitors
          </label>
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2"
            style={{ color: "var(--p-muted)" }}
          />
          <input
            id="monitor-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by name or type"
            className="pg-input min-h-[40px] pl-9 text-[14px]"
          />
        </div>
      </div>

      {/* Ledger Table */}
      <section className="pg-panel overflow-hidden">
        {filtered.length === 0 ? (
          <div
            className="px-6 py-12 text-center text-[15px]"
            style={{ color: "var(--p-muted)" }}
          >
            {monitors.length === 0
              ? "No monitors configured yet."
              : "No monitors match the current filter."}
          </div>
        ) : (
          <>
            <div
              className="hidden grid-cols-[minmax(0,1fr)_96px_90px_130px_84px] items-center gap-4 border-b px-5 py-2.5 text-[13px] font-medium md:grid"
              style={{
                borderColor: "var(--p-line)",
                color: "var(--p-muted)",
              }}
            >
              <span>Monitor</span>
              <span className="text-right">24h</span>
              <span className="text-right">Avg</span>
              <span className="text-right">Status</span>
              <span className="text-right">Actions</span>
            </div>
            <div
              className="divide-y"
              style={{ borderColor: "var(--p-line)" }}
            >
              {filtered.map((m) => {
                const meta = getMonitorTypeMeta(m.monitor_type);
                return (
                  <Link
                    key={m.id}
                    to={`/monitors/${m.id}`}
                    className="pg-row-link flex-col gap-3 px-5 py-4 no-underline md:grid md:grid-cols-[minmax(0,1fr)_96px_90px_130px_84px] md:items-center md:gap-4"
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
                        className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[12px]"
                        style={{ color: "var(--p-muted)" }}
                      >
                        <span>Every {m.interval_secs}s</span>
                        <span>
                          {m.assigned_regions.length > 0
                            ? m.assigned_regions.join(", ")
                            : "All regions"}
                        </span>
                        {m.tags.length > 0 && <span>#{m.tags.join(" #")}</span>}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 md:contents">
                      <div className="font-mono text-[14px] tabular-nums md:text-right">
                        <span style={{ color: "var(--p-ink)" }}>
                          {m.uptime_24h != null
                            ? `${m.uptime_24h.toFixed(2)}%`
                            : "—"}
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
                      <div className="flex items-center justify-end gap-1">
                        {m.monitor_type !== "heartbeat" && (
                          <button
                            type="button"
                            onClick={(e) => triggerNow(e, m)}
                            aria-label={`Run check now for ${m.name}`}
                            title="Run check now"
                            className="pg-icon-btn"
                          >
                            <RefreshCw className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => togglePause(e, m)}
                          aria-label={
                            m.paused ? `Resume ${m.name}` : `Pause ${m.name}`
                          }
                          title={m.paused ? "Resume" : "Pause"}
                          className="pg-icon-btn"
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
          </>
        )}
      </section>
    </div>
  );
}

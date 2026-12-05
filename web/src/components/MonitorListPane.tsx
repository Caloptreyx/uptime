import { ChevronDown, Plus, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import type { MonitorItem } from "../lib/api";
import { useMonitorData } from "../lib/monitor-data";
import { getMonitorTypeMeta } from "../lib/monitor-types";
import { formatDuration } from "../lib/time";
import { STATE_RANK, StatusGlyph, type UiState, uiState } from "./StatusBadge";
import { TickStrip } from "./TickStrip";

type Filter = "all" | "down" | "degraded" | "up";

export interface MonitorGroupView {
  id: string;
  name: string;
  monitors: MonitorItem[];
}

/** Monitors grouped by their group (ordered), loudest state first inside each group. */
export function groupMonitors(
  monitors: MonitorItem[],
  groups: Array<{ id: string; name: string; sort_order: number }>,
): MonitorGroupView[] {
  const order = [...groups].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
  const byGroup = new Map<string, MonitorItem[]>();
  for (const m of monitors) {
    const key = m.group_id && order.some((g) => g.id === m.group_id) ? m.group_id : "";
    const list = byGroup.get(key) ?? [];
    list.push(m);
    byGroup.set(key, list);
  }
  const sortList = (list: MonitorItem[]) =>
    list.sort(
      (a, b) =>
        STATE_RANK[uiState(a.status, a.paused)] - STATE_RANK[uiState(b.status, b.paused)] ||
        a.name.localeCompare(b.name),
    );
  const out: MonitorGroupView[] = [];
  for (const g of order) {
    const list = byGroup.get(g.id);
    if (list?.length) out.push({ id: g.id, name: g.name, monitors: sortList(list) });
  }
  const loose = byGroup.get("");
  if (loose?.length) out.push({ id: "", name: out.length ? "Ungrouped" : "Monitors", monitors: sortList(loose) });
  return out;
}

/** Right-hand figure of a monitor row: time down, push age, latency, or "paused". */
export function monitorFigure(m: MonitorItem, now = Date.now()): { text: string; state?: UiState } {
  const state = uiState(m.status, m.paused);
  if (state === "paused") return { text: "paused" };
  if (state === "down") return { text: formatDuration(now - new Date(m.status_since).getTime()), state };
  if (m.monitor_type === "heartbeat") {
    const last = m.last_heartbeat_at ?? m.last_checked_at;
    return { text: last ? formatDuration(now - new Date(last).getTime()) : "never" };
  }
  if (m.avg_latency_24h == null) return { text: "" };
  return {
    text: `${Math.round(m.avg_latency_24h)}`,
    state: state === "degraded" ? state : undefined,
  };
}

function matches(m: MonitorItem, q: string): boolean {
  if (!q) return true;
  const hay = `${m.name} ${m.monitor_type} ${getMonitorTypeMeta(m.monitor_type).label} ${m.tags.join(" ")}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((w) => hay.includes(w));
}

/** The persistent monitor list beside the main pane (desktop, 1280px and wider). */
export function MonitorListPane({ header }: { header: React.ReactNode }) {
  const { monitors, groups, history, error } = useMonitorData();
  const location = useLocation();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const counts = useMemo(() => {
    const c = { all: 0, down: 0, degraded: 0, up: 0 };
    for (const m of monitors ?? []) {
      c.all += 1;
      const s = uiState(m.status, m.paused);
      if (s === "down" || s === "degraded" || s === "up") c[s] += 1;
    }
    return c;
  }, [monitors]);

  const grouped = useMemo(() => {
    const list = (monitors ?? []).filter(
      (m) => matches(m, query.trim()) && (filter === "all" || uiState(m.status, m.paused) === filter),
    );
    return groupMonitors(list, groups);
  }, [monitors, groups, query, filter]);

  const current = location.pathname.match(/^\/monitors\/([^/]+)/)?.[1];
  const now = Date.now();
  const filters: Array<{ id: Filter; label: string; state?: UiState }> = [
    { id: "all", label: "All" },
    { id: "down", label: "Down", state: "down" },
    { id: "degraded", label: "Degraded", state: "degraded" },
    { id: "up", label: "Up", state: "up" },
  ];

  return (
    <aside className="pg-listpane" aria-label="Monitor list">
      <div className="shrink-0 border-b px-3 pb-3 pt-2.5" style={{ borderColor: "var(--p-line)" }}>
        {header}
        <div className="mt-2.5 flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
              style={{ color: "var(--p-muted)" }}
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter monitors"
              aria-label="Filter monitors by name, kind or tag"
              className="pg-input"
              style={{ minHeight: 32, paddingLeft: 30, paddingRight: query ? 30 : 10, fontSize: 13 }}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center"
                style={{ color: "var(--p-muted)" }}
                aria-label="Clear filter"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
          <Link
            to="/monitors/new"
            className="pg-icon-btn"
            style={{ border: "1px solid var(--p-line-strong)", width: 32, height: 32 }}
            aria-label="Add monitor"
            data-tip="Add monitor"
            data-tip-side="top"
          >
            <Plus aria-hidden="true" />
          </Link>
        </div>
        <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Show monitors by state">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              className="pg-filter"
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
              style={{ minHeight: 26 }}
            >
              {f.state && <StatusGlyph state={f.state} size={8} />}
              {f.label}
              <span className="pg-num" style={{ opacity: 0.8 }}>
                {counts[f.id]}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto py-1.5">
        {monitors === null && (
          <div className="space-y-2 px-3 py-2" role="status" aria-label="Loading monitors">
            {Array.from({ length: 10 }, (_, i) => (
              <div key={i} className="pg-skeleton h-5" />
            ))}
          </div>
        )}
        {monitors && error && (
          <p className="px-4 py-3 text-[13px]" style={{ color: "var(--st-down)" }} role="alert">
            {error}
          </p>
        )}
        {monitors && monitors.length === 0 && !error && (
          <div className="px-4 py-4 text-[13px]" style={{ color: "var(--p-muted)" }}>
            No monitors yet.{" "}
            <Link to="/monitors/new" className="pg-link">
              Add the first one
            </Link>
          </div>
        )}
        {monitors && monitors.length > 0 && grouped.length === 0 && (
          <p className="px-4 py-3 text-[13px]" style={{ color: "var(--p-muted)" }}>
            No monitor matches this filter.
          </p>
        )}
        {grouped.map((g) => {
          const isCollapsed = collapsed.has(g.id);
          const listId = `pane-group-${g.id || "loose"}`;
          return (
            <section key={g.id || "loose"} aria-label={g.name}>
              <button
                type="button"
                className="flex w-full items-center gap-1.5 px-3.5 pb-1 pt-2.5 text-left text-[12px] font-medium"
                style={{ color: "var(--p-muted)" }}
                aria-expanded={!isCollapsed}
                aria-controls={listId}
                onClick={() =>
                  setCollapsed((prev) => {
                    const next = new Set(prev);
                    if (next.has(g.id)) next.delete(g.id);
                    else next.add(g.id);
                    return next;
                  })
                }
              >
                <ChevronDown
                  className="h-3 w-3 shrink-0 transition-transform"
                  style={{ transform: isCollapsed ? "rotate(-90deg)" : undefined }}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">{g.name}</span>
                <span className="pg-num">{g.monitors.length}</span>
              </button>
              {!isCollapsed && (
                <ul id={listId}>
                  {g.monitors.map((m) => {
                    const state = uiState(m.status, m.paused);
                    const fig = monitorFigure(m, now);
                    return (
                      <li key={m.id}>
                        <Link
                          to={`/monitors/${m.id}`}
                          className="pg-listpane__row"
                          aria-current={current === m.id ? "page" : undefined}
                        >
                          <StatusGlyph state={state} size={9} />
                          <span
                            className="truncate"
                            title={`${m.name}, ${getMonitorTypeMeta(m.monitor_type).label}`}
                            style={state === "paused" ? { color: "var(--p-muted)" } : undefined}
                          >
                            {m.name}
                            <span className="sr-only">, {state}</span>
                          </span>
                          <TickStrip slots={history.get(m.id)} height={13} latency />
                          <span
                            className="pg-num text-right text-[12px]"
                            style={{
                              color: fig.state ? `var(--st-${fig.state === "degraded" ? "warn" : "down"})` : "var(--p-muted)",
                            }}
                          >
                            {fig.text}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </aside>
  );
}

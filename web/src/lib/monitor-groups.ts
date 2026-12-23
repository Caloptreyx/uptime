import { STATE_RANK, type UiState, uiState } from "../components/StatusBadge";
import type { MonitorItem } from "./api";
import { formatDuration } from "./time";

export interface MonitorGroupView {
  /** Empty for monitors without a group. */
  id: string;
  name: string;
  monitors: MonitorItem[];
}

/** Monitors by group in the workspace's group order, the loudest state first inside each group. */
export function groupMonitors(
  monitors: MonitorItem[],
  groups: Array<{ id: string; name: string; sort_order: number }>,
): MonitorGroupView[] {
  const order = [...groups].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
  const known = new Set(order.map((g) => g.id));
  const byGroup = new Map<string, MonitorItem[]>();
  for (const m of monitors) {
    const key = m.group_id && known.has(m.group_id) ? m.group_id : "";
    const list = byGroup.get(key);
    if (list) list.push(m);
    else byGroup.set(key, [m]);
  }
  for (const list of byGroup.values()) {
    list.sort(
      (a, b) =>
        STATE_RANK[uiState(a.status, a.paused)] - STATE_RANK[uiState(b.status, b.paused)] ||
        a.name.localeCompare(b.name),
    );
  }
  const out: MonitorGroupView[] = [];
  for (const g of order) {
    const list = byGroup.get(g.id);
    if (list) out.push({ id: g.id, name: g.name, monitors: list });
  }
  const loose = byGroup.get("");
  if (loose) out.push({ id: "", name: out.length ? "Ungrouped" : "Monitors", monitors: loose });
  return out;
}

/** The figure that matters for a monitor now: time in its bad state, push age, or latency. */
export function monitorFigure(m: MonitorItem, now: number): { text: string; state?: UiState } {
  const state = uiState(m.status, m.paused);
  if (state === "paused") return { text: "" };
  if (state === "down") return { text: `for ${formatDuration(now - new Date(m.status_since).getTime())}`, state };
  if (m.monitor_type === "heartbeat") {
    const last = m.last_heartbeat_at ?? m.last_checked_at;
    return { text: last ? `${formatDuration(now - new Date(last).getTime())} ago` : "No push yet" };
  }
  if (m.avg_latency_24h == null) return { text: "" };
  return { text: `${Math.round(m.avg_latency_24h)} ms`, state: state === "degraded" ? state : undefined };
}

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  type HistorySlot,
  type MonitorGroupItem,
  type MonitorHistoryResponse,
  type MonitorItem,
  type OverviewStats,
  api,
} from "./api";

/**
 * The organization's monitors, groups, overview counts and 24-hour history, loaded once for the
 * shell (monitor list pane, rail counts) and the views that list monitors. Reloads on live events.
 */
export interface MonitorData {
  monitors: MonitorItem[] | null;
  groups: MonitorGroupItem[];
  overview: OverviewStats | null;
  /** Hourly slots per monitor id; empty when the server has no history endpoint (pre-1.0.7). */
  history: Map<string, Array<HistorySlot | null>>;
  historyStart: string | null;
  error: string | null;
  reload: () => void;
}

const MonitorDataContext = createContext<MonitorData | null>(null);

export function MonitorDataProvider({
  orgId,
  liveTick,
  children,
}: {
  orgId: string | null;
  liveTick: number;
  children: React.ReactNode;
}) {
  const [monitors, setMonitors] = useState<MonitorItem[] | null>(null);
  const [groups, setGroups] = useState<MonitorGroupItem[]>([]);
  const [overview, setOverview] = useState<OverviewStats | null>(null);
  const [history, setHistory] = useState<MonitorHistoryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const loaded = useRef<string | null>(null);

  useEffect(() => {
    if (!orgId) {
      setMonitors([]);
      return;
    }
    if (loaded.current !== orgId) {
      loaded.current = orgId;
      setMonitors(null);
      setHistory(null);
    }
    let cancelled = false;
    // Live events arrive in bursts (one per check); coalesce them into one reload.
    const t = setTimeout(async () => {
      const [m, g, o, h] = await Promise.allSettled([
        api<MonitorItem[]>("/api/v1/monitors"),
        api<MonitorGroupItem[]>("/api/v1/groups"),
        api<OverviewStats>("/api/v1/overview"),
        api<MonitorHistoryResponse>("/api/v1/monitors/history?window=24h"),
      ]);
      if (cancelled) return;
      if (m.status === "fulfilled") {
        setMonitors(m.value);
        setError(null);
      } else {
        setError(m.reason instanceof Error ? m.reason.message : "Could not load monitors.");
        setMonitors((prev) => prev ?? []);
      }
      if (g.status === "fulfilled") setGroups(g.value);
      if (o.status === "fulfilled") setOverview(o.value);
      if (h.status === "fulfilled") setHistory(h.value);
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [orgId, liveTick, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  const value = useMemo<MonitorData>(() => {
    const map = new Map<string, Array<HistorySlot | null>>();
    for (const m of history?.monitors ?? []) map.set(m.monitor_id, m.slots);
    return {
      monitors,
      groups,
      overview,
      history: map,
      historyStart: history?.start ?? null,
      error,
      reload,
    };
  }, [monitors, groups, overview, history, error, reload]);

  return <MonitorDataContext.Provider value={value}>{children}</MonitorDataContext.Provider>;
}

export function useMonitorData(): MonitorData {
  const ctx = useContext(MonitorDataContext);
  if (!ctx) throw new Error("useMonitorData must be used inside MonitorDataProvider");
  return ctx;
}

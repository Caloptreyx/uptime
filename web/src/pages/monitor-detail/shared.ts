import type { ReactNode } from "react";
import type { UiState } from "../../components/StatusBadge";
import type { MonitorDetail, MonitorItem, WorkerItem } from "../../lib/api";
import { formatCount, plural } from "../../lib/format";

export type Json = Record<string, unknown>;
export type Check = MonitorDetail["recent_checks"][number];
export type RegionState = MonitorDetail["regions"][number];

export const GAME_TYPES = ["minecraft_java", "minecraft_bedrock", "source_a2s", "fivem"];

/** `check_results.status` smallint, as stored by the server (`CheckStatus::as_smallint`). */
export const CHECK_STATE: Record<number, UiState> = {
  0: "down",
  1: "up",
  2: "degraded",
  3: "pending",
  4: "maintenance",
};

/** The stops a web request passes, in order, with their tint of ink. */
export const PHASES = [
  ["dns", "DNS", "var(--mon-ph-dns)"],
  ["tcp", "TCP", "var(--mon-ph-tcp)"],
  ["tls", "TLS", "var(--mon-ph-tls)"],
  ["ttfb", "First byte", "var(--mon-ph-ttfb)"],
] as const;

export const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
export const numOr = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Interval as "60s", "5m", "24h", "2d". */
export function every(secs: number): string {
  if (secs % 86400 === 0) return secs === 86400 ? "24h" : `${secs / 86400}d`;
  if (secs % 3600 === 0) return `${secs / 3600}h`;
  if (secs >= 120 && secs % 60 === 0) return `${secs / 60}m`;
  return `${secs}s`;
}

/** Number and unit for a key figure; ms below 10 s, seconds above. */
export function msParts(v: number | null | undefined): [string, string] {
  if (v == null) return ["n/a", ""];
  if (v >= 10_000) return [(v / 1000).toFixed(1), "s"];
  return [formatCount(v), "ms"];
}

const dayUtc = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

/** Time of day in UTC, with the date when it is not today: "04:25:47" or "Dec 3, 21:38:25". */
export function utcStamp(iso: string): string {
  const d = new Date(iso);
  const time = d.toISOString().slice(11, 19);
  const today = new Date().toISOString().slice(0, 10) === d.toISOString().slice(0, 10);
  return today ? time : `${dayUtc.format(d)}, ${time}`;
}

export function uptimeTone(v: number | null | undefined): string | undefined {
  if (v == null) return undefined;
  if (v < 95) return "var(--st-down)";
  if (v < 99) return "var(--st-warn)";
  return undefined;
}

/** What the monitor points at, for the header: method and URL, host and port, record and name. */
export function targetOf(m: MonitorItem, heartbeatUrl: string | null): { verb?: string; text: string } | null {
  const c = m.config as Json;
  switch (m.monitor_type) {
    case "http":
    case "http_keyword":
    case "http_json":
      return str(c.url) ? { verb: str(c.method) ?? "GET", text: String(c.url) } : null;
    case "http_synthetic": {
      const steps = Array.isArray(c.steps) ? (c.steps as Json[]) : [];
      const first = str(steps[0]?.url);
      return first ? { verb: plural(steps.length, "step"), text: first } : null;
    }
    case "icmp":
      return str(c.host) ? { text: String(c.host) } : null;
    case "grpc":
      return str(c.endpoint)
        ? { text: `${c.endpoint}${str(c.service) ? ` ${c.service}` : ""}` }
        : null;
    case "dns":
      return str(c.hostname)
        ? {
            verb: str(c.record_type)?.toUpperCase() ?? "A",
            text: `${c.hostname}${str(c.nameserver) ? ` @${c.nameserver}` : ""}`,
          }
        : null;
    case "rdap":
      return str(c.domain) ? { text: String(c.domain) } : null;
    case "external_status":
      return str(c.url) ? { text: String(c.url) } : null;
    case "heartbeat":
      return heartbeatUrl ? { text: heartbeatUrl } : null;
    default:
      return str(c.host) ? { text: `${c.host}${numOr(c.port) != null ? `:${c.port}` : ""}` } : null;
  }
}

/** Regions whose probes should run this monitor: assigned ones, or every probe region. */
export function expectedRegions(m: MonitorItem, workers: WorkerItem[]): string[] {
  if (m.monitor_type === "heartbeat") return [];
  const own = workers.filter((w) => w.org_id == null || w.org_id === m.org_id);
  const all = [...new Set(own.map((w) => w.region))];
  return m.assigned_regions.length > 0 ? m.assigned_regions : all;
}

/** Label and value pairs; falsy entries are skipped. */
export type FactRows = Array<[string, ReactNode] | false | null | undefined | "">;

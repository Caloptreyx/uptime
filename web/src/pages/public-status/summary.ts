import { type UiState } from "../../components/StatusBadge";
import type { PublicComponentItem, PublicSectionItem, PublicStatusPayload } from "../../lib/api";
import { capitalize, formatClockUtc, listNames, plural } from "../../lib/format";

export type PublicIncident = PublicStatusPayload["active_incidents"][number];
type PublicMaintenance = PublicStatusPayload["maintenances"][number];
type MaintenanceState = "live" | "scheduled" | "completed";
export type Maint = { mw: PublicMaintenance; state: MaintenanceState };

const MAINT_RANK: Record<MaintenanceState, number> = { live: 0, scheduled: 1, completed: 2 };

/** Words visitors read next to each glyph. */
export const PUBLIC_LABEL: Record<UiState, string> = {
  up: "Operational",
  degraded: "Degraded",
  down: "Down",
  maintenance: "Maintenance",
  paused: "Paused",
  pending: "No data",
};

const isAre = (n: number) => (n === 1 ? "is" : "are");

/** "Dec 4" for a UTC day key or ISO time. */
export function dayShort(isoOrDay: string): string {
  return new Date(isoOrDay).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function utcDayKey(iso: string | number): string {
  return new Date(iso).toISOString().slice(0, 10);
}

/** Maintenance window in UTC: "Dec 4, 04:04 to 05:04 UTC". */
export function utcWindow(start: string, end: string): string {
  const s = formatClockUtc(start).replace(" UTC", "");
  const e = formatClockUtc(end).replace(" UTC", "");
  if (utcDayKey(start) === utcDayKey(end)) return `${dayShort(start)}, ${s} to ${e} UTC`;
  return `${dayShort(start)}, ${s} UTC to ${dayShort(end)}, ${e} UTC`;
}

export function sectionState(sec: PublicSectionItem): UiState {
  if (sec.components.length > 0 && sec.components.every((c) => c.status === "paused")) return "paused";
  switch (sec.overall_status) {
    case "major_outage":
    case "partial_outage":
      return "down";
    case "degraded_performance":
      return "degraded";
    case "under_maintenance":
      return "maintenance";
    default:
      return "up";
  }
}

export function severityState(severity: string): UiState {
  const s = severity.toLowerCase();
  if (s === "critical" || s === "major") return "down";
  if (s === "minor") return "degraded";
  return "maintenance";
}

export function severityLabel(severity: string): string {
  const s = severity.toLowerCase();
  if (s === "critical" || s === "major") return `${capitalize(s)} outage`;
  if (s === "minor") return "Minor impact";
  return capitalize(s) || "Notice";
}

/**
 * Windows with their state, in-progress first, then upcoming (soonest first), then completed (latest
 * first). The API also returns windows that ended in the last 7 days.
 */
export function orderMaintenance(windows: PublicMaintenance[], now: number): Maint[] {
  return windows
    .map((mw): Maint => {
      if (new Date(mw.ends_at).getTime() <= now) return { mw, state: "completed" };
      return { mw, state: new Date(mw.starts_at).getTime() <= now ? "live" : "scheduled" };
    })
    .sort((a, b) => {
      if (a.state !== b.state) return MAINT_RANK[a.state] - MAINT_RANK[b.state];
      const diff = new Date(a.mw.starts_at).getTime() - new Date(b.mw.starts_at).getTime();
      return a.state === "completed" ? -diff : diff;
    });
}

/** The page's sections, or components grouped by name on servers that do not send sections. */
export function pageSections(data: PublicStatusPayload): PublicSectionItem[] {
  if (data.sections?.length) return data.sections;
  const byName = new Map<string, PublicComponentItem[]>();
  for (const c of data.components) byName.set(c.group_name, [...(byName.get(c.group_name) ?? []), c]);
  return [...byName].map(([name, components], i) => ({
    id: null,
    name,
    sort_order: i,
    collapsible: data.sections_collapsible_default ?? true,
    collapsed_by_default: data.sections_collapsed_default ?? false,
    overall_status: "operational",
    uptime_pct: null,
    components,
  }));
}

export interface Summary {
  state: UiState;
  /** "Billing webhooks is down" */
  headline: string;
  /** What else is affected, what still runs and what is planned. */
  detail: string;
  /** "Partial outage" */
  short: string;
  up: number;
  /** Components that are checked (not paused). */
  active: number;
}

/** "06:24 UTC", with the date when it is not today. */
function utcMoment(iso: string): string {
  return utcDayKey(iso) === utcDayKey(Date.now()) ? formatClockUtc(iso) : `${dayShort(iso)}, ${formatClockUtc(iso)}`;
}

/** The page state in one headline and a few plain sentences. */
export function deriveSummary(data: PublicStatusPayload, live: PublicMaintenance[]): Summary {
  const names = (status: string) => data.components.filter((c) => c.status === status).map((c) => c.name);
  const down = names("down");
  const degraded = names("degraded");
  const maint = names("maintenance");
  const up = names("up").length;
  const paused = names("paused").length;
  const active = data.components.length - paused;
  const affected = down.length + degraded.length + maint.length;
  const incidents = data.active_incidents.length;

  if (data.components.length === 0) {
    return {
      state: "pending",
      headline: "Nothing to show yet",
      detail: "Live status appears here once components are added to this page.",
      short: "No components yet",
      up,
      active,
    };
  }

  const slow = `${listNames(degraded)} ${isAre(degraded.length)} slower than usual`;
  const works = `${listNames(maint)} ${isAre(maint.length)} under maintenance`;
  let state: UiState = "up";
  let short = "All systems operational";
  let headline = "All systems working";
  if (down.length) {
    state = "down";
    short = down.length * 2 >= active ? "Major outage" : "Partial outage";
    headline = `${listNames(down)} ${isAre(down.length)} down`;
  } else if (degraded.length) {
    state = "degraded";
    short = "Degraded performance";
    headline = slow;
  } else if (incidents > 0) {
    // A declared incident while every check passes must not sit under a green sign.
    state = "degraded";
    short = plural(incidents, "active incident");
    headline = `We are working on ${incidents === 1 ? "an incident" : `${incidents} incidents`}`;
  } else if (maint.length) {
    state = "maintenance";
    short = "Under maintenance";
    headline = works;
  }

  const detail: string[] = [];
  if (down.length && degraded.length) detail.push(`${slow}.`);
  if ((down.length || degraded.length || incidents > 0) && maint.length) detail.push(`${works}.`);
  if (affected > 0) detail.push(`${up} of ${active} components work normally.`);
  else if (incidents > 0) detail.push("Automated checks pass for every component.");
  else detail.push(active === 1 ? "Its last check passed." : `The last check passed for all ${active} components.`);
  for (const mw of live.slice(0, 2)) detail.push(`${mw.title} runs until ${utcMoment(mw.ends_at)}.`);
  if (paused > 0) detail.push(`${plural(paused, "component")} ${isAre(paused)} paused and not checked.`);
  return { state, headline, detail: detail.join(" "), short, up, active };
}

export type LogEntry =
  | { kind: "day"; day: string; incidents: PublicIncident[] }
  | { kind: "quiet"; from: string; to: string };

/**
 * Days from today back over the incident window, newest first. Quiet days older than
 * `keepDays` merge into ranges like "Dec 2 to 3".
 */
export function buildDayLog(incidents: PublicIncident[], windowDays: number, keepDays: number, now: number): LogEntry[] {
  const byDay = new Map<string, PublicIncident[]>();
  let oldest = now - (windowDays - 1) * 86_400_000;
  for (const inc of incidents) {
    const k = utcDayKey(inc.started_at);
    byDay.set(k, [...(byDay.get(k) ?? []), inc]);
    oldest = Math.min(oldest, new Date(inc.started_at).getTime());
  }
  const out: LogEntry[] = [];
  const todayKey = utcDayKey(now);
  let t = new Date(`${todayKey}T00:00:00Z`).getTime();
  let i = 0;
  while (t >= new Date(`${utcDayKey(oldest)}T00:00:00Z`).getTime()) {
    const k = utcDayKey(t);
    const list = byDay.get(k);
    if (list || i < keepDays) out.push({ kind: "day", day: k, incidents: list ?? [] });
    else {
      const last = out[out.length - 1];
      if (last && last.kind === "quiet") last.from = k;
      else out.push({ kind: "quiet", from: k, to: k });
    }
    t -= 86_400_000;
    i += 1;
  }
  return out;
}

export function quietLabel(from: string, to: string): string {
  if (from === to) return dayShort(from);
  const f = new Date(from);
  const tt = new Date(to);
  if (f.getUTCMonth() === tt.getUTCMonth()) return `${dayShort(from)} to ${tt.getUTCDate()}`;
  return `${dayShort(from)} to ${dayShort(to)}`;
}


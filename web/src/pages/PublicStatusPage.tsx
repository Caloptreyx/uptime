import {
  Activity,
  Bell,
  Braces,
  CalendarClock,
  ChevronDown,
  CircleCheck,
  CircleX,
  Code,
  Eye,
  EyeOff,
  Image,
  Lock,
  Mail,
  Moon,
  RefreshCw,
  Rss,
  SearchX,
  Sun,
  TriangleAlert,
  Webhook,
  Wrench,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { useParams } from "react-router-dom";
import { ArrowGlyph, BrandMark } from "../components/BrandMark";
import { CopyButton } from "../components/CopyButton";
import { EmptyState } from "../components/EmptyState";
import { Menu, type MenuEntry } from "../components/Menu";
import { StatusGlyph, type UiState, uiState } from "../components/StatusBadge";
import {
  type PublicComponentItem,
  type PublicSectionItem,
  type PublicStatusLockedPayload,
  type PublicStatusPayload,
  api,
} from "../lib/api";
import { formatClockUtc, formatDateTime } from "../lib/format";
import { COLOR_THEMES, isLightColorTheme, resolveDataThemeAttr } from "../lib/status-themes";
import { formatDuration, relativeTime } from "../lib/time";
import { UptimeBars } from "./public-status/UptimeBars";
import "../styles/public-status.css";

type Layout = "classic" | "signal" | "flat" | "spark";
type Tone = "up" | "warn" | "down" | "info" | "neutral";
type PublicIncident = PublicStatusPayload["active_incidents"][number];
type PastIncident = PublicStatusPayload["recent_incidents"][number];
type PublicMaintenance = PublicStatusPayload["maintenances"][number];
type LoadError = "not_found" | "network" | "unauthorized";
type MaintenanceState = "live" | "scheduled" | "completed";
type Maint = { mw: PublicMaintenance; state: MaintenanceState };

const MAINT_RANK: Record<MaintenanceState, number> = { live: 0, scheduled: 1, completed: 2 };
const MAINT_LABEL: Record<MaintenanceState, string> = {
  live: "In progress",
  scheduled: "Scheduled",
  completed: "Completed",
};

const TONE_COLOR: Record<Tone, { color: string; bg: string; line: string }> = {
  up: { color: "var(--st-up)", bg: "var(--st-up-bg)", line: "var(--st-up-line)" },
  warn: { color: "var(--st-warn)", bg: "var(--st-warn-bg)", line: "var(--st-warn-line)" },
  down: { color: "var(--st-down)", bg: "var(--st-down-bg)", line: "var(--st-down-line)" },
  info: { color: "var(--st-info)", bg: "var(--st-info-bg)", line: "var(--st-info-line)" },
  neutral: { color: "var(--st-paused)", bg: "var(--st-paused-bg)", line: "var(--st-paused-line)" },
};

const TONE_STATE: Record<Tone, UiState> = {
  up: "up",
  warn: "degraded",
  down: "down",
  info: "maintenance",
  neutral: "pending",
};

const STATE_TONE: Record<UiState, Tone> = {
  up: "up",
  degraded: "warn",
  down: "down",
  maintenance: "info",
  paused: "neutral",
  pending: "neutral",
};

/** Words visitors read next to each glyph. */
const PUBLIC_LABEL: Record<UiState, string> = {
  up: "Operational",
  degraded: "Degraded",
  down: "Down",
  maintenance: "Maintenance",
  paused: "Paused",
  pending: "No data",
};

const LAYOUT_WIDTH: Record<Layout, string> = {
  classic: "max-w-[1184px]",
  signal: "max-w-[924px]",
  flat: "max-w-[1024px]",
  spark: "max-w-[724px]",
};

/* ---------- formatting ---------- */

function capitalize(s: string): string {
  const t = s.replace(/_/g, " ").trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

const isAre = (n: number) => (n === 1 ? "is" : "are");

/** "Dec 4" for a UTC day key or ISO time. */
function dayShort(isoOrDay: string): string {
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
function utcWindow(start: string, end: string): string {
  const s = formatClockUtc(start).replace(" UTC", "");
  const e = formatClockUtc(end).replace(" UTC", "");
  if (utcDayKey(start) === utcDayKey(end)) return `${dayShort(start)}, ${s} to ${e} UTC`;
  return `${dayShort(start)}, ${s} UTC to ${dayShort(end)}, ${e} UTC`;
}

/** Time with its zone, the visitor's local reading in the tooltip. */
function Clock({ iso, prefix, relative }: { iso: string; prefix?: string; relative?: boolean }) {
  return (
    <time dateTime={iso} title={formatDateTime(iso)}>
      {prefix}
      <span className="pg-num">{formatClockUtc(iso)}</span>
      {relative && <span>, {relativeTime(iso)}</span>}
    </time>
  );
}

/** First sentence of a long message; the whole text stays in the title. */
function firstSentence(text: string): { short: string; cut: boolean } {
  if (text.length <= 160) return { short: text, cut: false };
  const m = text.match(/^(.{20,220}?[.!?])(\s|$)/);
  if (m && m[1].length < text.trim().length) return { short: m[1], cut: true };
  return { short: text, cut: false };
}

/* ---------- status mapping ---------- */

function sectionState(sec: PublicSectionItem): UiState {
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

function severityTone(severity: string): Tone {
  const s = severity.toLowerCase();
  if (s === "critical" || s === "major") return "down";
  if (s === "minor") return "warn";
  return "info";
}

function severityLabel(severity: string): string {
  const s = severity.toLowerCase();
  if (s === "critical" || s === "major") return `${capitalize(s)} outage`;
  if (s === "minor") return "Minor impact";
  return capitalize(s) || "Notice";
}

function StateWord({ state, label, className = "" }: { state: UiState; label?: string; className?: string }) {
  return (
    <span className={`pg-state ${className}`} data-state={state}>
      <StatusGlyph state={state} />
      {label ?? PUBLIC_LABEL[state]}
    </span>
  );
}

interface Summary {
  tone: Tone;
  state: UiState;
  /** Board: "2 incidents open. Billing webhooks is down." */
  sentence: string;
  /** Sentences after the lead one. */
  detail: string;
  /** Rows: "Partial outage". */
  short: string;
  /** Newspaper: "Billing webhooks is down". */
  headline: string;
  /** Newspaper standfirst. */
  standfirst: string;
  /** Calendar: "Some systems are having trouble". */
  friendly: string;
  up: number;
  active: number;
  paused: number;
}

function deriveSummary(data: PublicStatusPayload, liveMaint: Maint[]): Summary {
  const comps = data.components;
  const paused = comps.filter((c) => c.status === "paused").length;
  const active = comps.length - paused;
  const names = (status: string) => comps.filter((c) => c.status === status).map((c) => c.name);
  const down = names("down");
  const degraded = names("degraded");
  const maint = names("maintenance");
  const up = comps.filter((c) => c.status === "up").length;
  const affected = down.length + degraded.length + maint.length;
  const incidents = data.active_incidents.length;

  let tone: Tone = "up";
  let short = "All systems operational";
  switch (data.overall_status) {
    case "major_outage":
    case "partial_outage":
      tone = "down";
      short = down.length * 2 >= Math.max(1, active) ? "Major outage" : "Partial outage";
      break;
    case "degraded_performance":
      tone = "warn";
      short = "Degraded performance";
      break;
    case "under_maintenance":
      tone = "info";
      short = "Under maintenance";
      break;
  }
  if (tone === "up" && down.length > 0) {
    tone = "down";
    short = "Partial outage";
  }
  // A declared incident while every check passes must not sit under a green band.
  if (tone === "up" && incidents > 0) {
    tone = "warn";
    short = incidents === 1 ? "Active incident" : "Active incidents";
  }
  if (comps.length === 0) {
    tone = "neutral";
    short = "No components yet";
  }

  const lead: string[] = [];
  if (incidents > 0) lead.push(`${plural(incidents, "incident")} open.`);
  if (down.length) lead.push(`${listNames(down)} ${isAre(down.length)} down.`);
  else if (degraded.length) lead.push(`${listNames(degraded)} ${isAre(degraded.length)} running slower than usual.`);
  else if (maint.length) lead.push(`${listNames(maint)} ${isAre(maint.length)} under maintenance.`);

  const rest: string[] = [];
  if (down.length && degraded.length)
    rest.push(`${listNames(degraded)} ${isAre(degraded.length)} running slower than usual.`);
  if ((down.length || degraded.length) && maint.length)
    rest.push(`${listNames(maint)} ${isAre(maint.length)} under maintenance.`);
  if (affected > 0 && affected < active) rest.push("All other systems are running.");
  for (const m of liveMaint.slice(0, 2))
    rest.push(`${m.mw.title} runs until ${formatClockUtc(m.mw.ends_at)}.`);
  if (affected === 0 && incidents > 0 && active > 0)
    rest.push(`Automated checks are passing for ${active === 1 ? "the component" : `all ${active} components`}.`);
  if (paused > 0) rest.push(`${plural(paused, "component")} ${isAre(paused)} paused and not checked.`);

  let sentence = lead.join(" ");
  if (!sentence) sentence = comps.length === 0 ? "No components published yet." : "All systems are working.";
  if (comps.length === 0) rest.push("Live status will appear here once components are added to this page.");
  else if (affected === 0 && incidents === 0)
    rest.unshift(active === 1 ? "The component on this page is running normally." : `All ${active} components are running normally.`);

  let headline = "All systems working";
  if (comps.length === 0) headline = "No components published yet";
  else if (down.length) headline = `${listNames(down)} ${isAre(down.length)} down`;
  else if (degraded.length) headline = `${listNames(degraded)} ${isAre(degraded.length)} running slow`;
  else if (maint.length) headline = `${listNames(maint)} ${isAre(maint.length)} under maintenance`;
  else if (incidents > 0) headline = incidents === 1 ? "We are working on an incident" : `We are working on ${incidents} incidents`;

  const stand: string[] = [];
  if (active > 0) stand.push(`${up} of ${active} components are working normally.`);
  if (incidents > 0) stand.push(`We are working on ${plural(incidents, "open incident")}, with updates below.`);
  for (const m of liveMaint.slice(0, 1)) stand.push(`${m.mw.title} runs until ${formatClockUtc(m.mw.ends_at)}.`);
  if (paused > 0) stand.push(`${plural(paused, "component")} ${isAre(paused)} paused.`);
  if (comps.length === 0) stand.push("Live status will appear here once components are added to this page.");

  const friendly =
    tone === "up"
      ? "Everything is running"
      : tone === "down"
        ? "Some systems are having trouble"
        : tone === "info"
          ? "Planned maintenance in progress"
          : tone === "warn"
            ? affected > 0
              ? "Some systems are slow"
              : "We are looking into an issue"
            : "Nothing to show yet";

  return {
    tone,
    state: TONE_STATE[tone],
    sentence,
    detail: rest.join(" "),
    short,
    headline,
    standfirst: stand.join(" "),
    friendly,
    up,
    active,
    paused,
  };
}

function ToneIcon({ tone, className }: { tone: Tone; className?: string }) {
  const Icon =
    tone === "up"
      ? CircleCheck
      : tone === "down"
        ? CircleX
        : tone === "info"
          ? Wrench
          : tone === "warn"
            ? TriangleAlert
            : Activity;
  return <Icon className={className} aria-hidden="true" />;
}

/* ---------- incident log by day ---------- */

type LogEntry =
  | { kind: "day"; day: string; incidents: PastIncident[] }
  | { kind: "quiet"; from: string; to: string };

/**
 * Days from today back over the incident window, newest first. Quiet days older than
 * `keepDays` merge into ranges like "Dec 2 to 3".
 */
function buildDayLog(incidents: PastIncident[], windowDays: number, keepDays: number, now: number): LogEntry[] {
  const byDay = new Map<string, PastIncident[]>();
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

function quietLabel(from: string, to: string): string {
  if (from === to) return dayShort(from);
  const f = new Date(from);
  const tt = new Date(to);
  if (f.getUTCMonth() === tt.getUTCMonth()) return `${dayShort(from)} to ${tt.getUTCDate()}`;
  return `${dayShort(from)} to ${dayShort(to)}`;
}

function resolvedAfter(inc: PastIncident): string {
  return inc.resolved_at
    ? `Resolved after ${formatDuration(new Date(inc.resolved_at).getTime() - new Date(inc.started_at).getTime())}`
    : "Resolved";
}

/* ---------- small pieces ---------- */

function Cause({ text, className = "", style }: { text: string; className?: string; style?: React.CSSProperties }) {
  const [open, setOpen] = useState(false);
  const { short, cut } = firstSentence(text);
  return (
    <p className={`[overflow-wrap:anywhere] ${className}`} style={style} title={cut && !open ? text : undefined}>
      {open || !cut ? text : short}
      {cut && (
        <>
          {" "}
          <button type="button" className="pg-link text-[13px]" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? "Show less" : "Read more"}
          </button>
        </>
      )}
    </p>
  );
}

function UptimeValue({ value, precision, className = "" }: { value: number | null; precision: number; className?: string }) {
  return (
    <span className={`pg-num text-[13px] ${className}`} style={{ color: value != null ? "var(--p-ink)" : "var(--p-muted)" }}>
      {value != null ? `${value.toFixed(precision)}%` : "No data"}
    </span>
  );
}

/**
 * Section heading. Collapsible sections use a real button (aria-expanded + aria-controls) whose hit
 * area stretches over the whole row; the rollup meta sits outside the heading name.
 */
function SectionHeader({
  sec,
  state,
  collapsed,
  onToggle,
  panelId,
  className,
  titleClassName,
  meta,
  level = 2,
}: {
  level?: 2 | 3;
  sec: PublicSectionItem;
  state: UiState;
  collapsed: boolean;
  onToggle: () => void;
  panelId: string;
  className: string;
  titleClassName: string;
  meta: ReactNode;
}) {
  const Heading = level === 3 ? "h3" : "h2";
  const label = (
    <>
      <StatusGlyph state={state} />
      <span className="truncate">{sec.name}</span>
    </>
  );
  return (
    <div className={`relative flex items-center gap-x-3 gap-y-1 ${className}`}>
      <Heading className={`min-w-0 flex-1 ${titleClassName}`}>
        {sec.collapsible ? (
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-controls={panelId}
            onClick={onToggle}
            className="inline-flex min-h-[32px] max-w-full items-center gap-2 text-left after:absolute after:inset-0 after:content-['']"
            style={{ color: "inherit", font: "inherit", letterSpacing: "inherit" }}
          >
            {label}
          </button>
        ) : (
          <span className="inline-flex min-h-[32px] max-w-full items-center gap-2">{label}</span>
        )}
      </Heading>
      <div className="flex shrink-0 items-center gap-x-3">
        {meta}
        {sec.collapsible && (
          <ChevronDown
            aria-hidden="true"
            className="h-4 w-4 shrink-0 transition-transform"
            style={{ color: "var(--p-muted)", transform: collapsed ? "rotate(-90deg)" : undefined }}
          />
        )}
      </div>
    </div>
  );
}

function PoweredBy() {
  return (
    <p className="inline-flex items-center gap-2">
      <BrandMark size={16} />
      Powered by Uptime
    </p>
  );
}

/* ---------- page ---------- */

export function PublicStatusPage({
  initialData,
  initialLocked,
}: {
  initialData?: PublicStatusPayload;
  initialLocked?: PublicStatusLockedPayload;
}) {
  const { slug: routeSlug } = useParams();
  const uid = useId();
  const [data, setData] = useState<PublicStatusPayload | null>(initialData ?? null);
  const [locked, setLocked] = useState<PublicStatusLockedPayload | null>(initialLocked ?? null);
  const [err, setErr] = useState<LoadError | null>(null);
  const [retrying, setRetrying] = useState(false);

  // Unlock gate state
  const [unlockPassword, setUnlockPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockErr, setUnlockErr] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [lockNow, setLockNow] = useState(() => Date.now());

  // Subscribe state (email or webhook)
  const [subMode, setSubMode] = useState<"email" | "webhook">("email");
  const [email, setEmail] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [subscribedTo, setSubscribedTo] = useState<string | null>(null);
  const [confirmPending, setConfirmPending] = useState(false);
  const [subErr, setSubErr] = useState<string | null>(null);

  // Theme override + system preference tracking
  const [themeOverride, setThemeOverride] = useState<string | null>(null);
  const [systemPrefersLight, setSystemPrefersLight] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: light)").matches : false,
  );

  // Collapsed section map (sectionKey -> boolean)
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});

  // Re-render once a minute so relative times ("3m ago") stay honest.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setTick((v) => v + 1), 60_000);
    return () => window.clearInterval(t);
  }, []);

  // Lockout countdown on the password page.
  useEffect(() => {
    if (lockedUntil == null) return;
    const t = window.setInterval(() => {
      const now = Date.now();
      setLockNow(now);
      if (now >= lockedUntil) {
        setLockedUntil(null);
        setUnlockErr(null);
      }
    }, 1000);
    return () => window.clearInterval(t);
  }, [lockedUntil]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const listener = (e: MediaQueryListEvent) => setSystemPrefersLight(e.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);

  /** `silent` refreshes keep the current view on failure instead of showing an error screen. */
  const fetchBySlug = useCallback(async (slug: string, silent = false) => {
    if (!silent) setErr(null);
    try {
      const res = await fetch(`/api/v1/public/status/${slug}`, { credentials: "include" });
      if (res.ok) {
        const payload = (await res.json()) as PublicStatusPayload;
        setLocked(null);
        setData(payload);
      } else if (res.status === 401) {
        const body = (await res.json()) as PublicStatusLockedPayload;
        if (body?.password_required) {
          setData(null);
          setLocked(body);
        } else if (!silent) {
          setErr("unauthorized");
        }
      } else if (res.status === 404) {
        // Unpublished pages: a signed-in member of the page's workspace gets a preview;
        // everyone else (no session, other workspaces) gets the same not-found.
        const preview = await fetch(`/api/v1/status-pages/preview/${encodeURIComponent(slug)}`, {
          credentials: "include",
        });
        // Servers without the preview route answer with the SPA's HTML, so check the type.
        if (preview.ok && preview.headers.get("content-type")?.includes("application/json")) {
          setLocked(null);
          setData((await preview.json()) as PublicStatusPayload);
        } else if (!silent) {
          setErr("not_found");
        }
      } else if (!silent) {
        setErr("not_found");
      }
    } catch {
      if (!silent) setErr("network");
    }
  }, []);

  useEffect(() => {
    if (initialData) {
      setData(initialData);
      setLocked(null);
      return;
    }
    if (initialLocked) {
      setLocked(initialLocked);
      return;
    }
    if (!routeSlug) return;
    fetchBySlug(routeSlug);
  }, [routeSlug, initialData, initialLocked, fetchBySlug]);

  // Keep the page live: refetch every minute while the tab is visible and when it regains focus.
  const refreshSlug = data?.slug ?? null;
  useEffect(() => {
    if (!refreshSlug) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void fetchBySlug(refreshSlug, true);
    };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshSlug, fetchBySlug]);

  // Default collapsed state for sections; refreshes keep whatever the visitor toggled.
  useEffect(() => {
    if (!data?.sections) return;
    setCollapsedSections((prev) => {
      const next: Record<string, boolean> = {};
      for (const sec of data.sections) {
        const key = sec.id ?? sec.name;
        next[key] = key in prev ? prev[key] : sec.collapsible && sec.collapsed_by_default;
      }
      return next;
    });
  }, [data?.sections]);

  const activeSlug = data?.slug ?? locked?.slug ?? routeSlug;
  const baseTheme = data?.theme ?? locked?.theme ?? "forest";
  const effectiveTheme = themeOverride ?? baseTheme;
  const themeAttr = resolveDataThemeAttr(effectiveTheme, systemPrefersLight);
  const currentlyLight = isLightColorTheme(themeAttr);

  // Document title, description, theme color and favicon for this page. The server injects the
  // same tags into index.html for crawlers; this keeps them right in the SPA and restores the
  // app defaults when the visitor navigates away.
  const metaTitle = data?.title ?? locked?.title;
  const metaDescription =
    (data ? data.description : locked?.description) ??
    (metaTitle ? `Live status, uptime history and incidents for ${metaTitle}.` : "");
  const metaFavicon = data?.favicon_url ?? null;
  const metaThemeColor = COLOR_THEMES.find((c) => c.id === themeAttr)?.bg ?? COLOR_THEMES[0].bg;
  useEffect(() => {
    if (!metaTitle) return;
    const restore: Array<() => void> = [];
    const prevTitle = document.title;
    document.title = metaTitle;
    restore.push(() => {
      document.title = prevTitle;
    });
    const setHeadAttr = (selector: string, make: () => HTMLElement, attr: string, value: string) => {
      let el = document.head.querySelector<HTMLElement>(selector);
      const created = !el;
      if (!el) {
        el = make();
        document.head.appendChild(el);
      }
      const node = el;
      const prev = node.getAttribute(attr);
      node.setAttribute(attr, value);
      restore.push(() => {
        if (created) node.remove();
        else if (prev != null) node.setAttribute(attr, prev);
      });
    };
    const meta = (name: string) => () => {
      const m = document.createElement("meta");
      m.setAttribute("name", name);
      return m;
    };
    setHeadAttr("meta[name='description']", meta("description"), "content", metaDescription);
    setHeadAttr("meta[name='theme-color']", meta("theme-color"), "content", metaThemeColor);
    if (metaFavicon) {
      setHeadAttr(
        "link[rel='icon']",
        () => {
          const l = document.createElement("link");
          l.rel = "icon";
          return l;
        },
        "href",
        metaFavicon,
      );
      // The app icon is declared as SVG; drop the type so a PNG or ICO favicon still applies.
      const icon = document.head.querySelector<HTMLLinkElement>("link[rel='icon']");
      const prevType = icon?.getAttribute("type");
      if (icon && prevType) {
        icon.removeAttribute("type");
        restore.push(() => icon.setAttribute("type", prevType));
      }
    }
    return () => {
      for (const undo of restore.reverse()) undo();
    };
  }, [metaTitle, metaDescription, metaFavicon, metaThemeColor]);

  const toggleLightDark = () => {
    if (currentlyLight) {
      setThemeOverride(!isLightColorTheme(baseTheme) && baseTheme !== "system" ? baseTheme : "forest");
    } else {
      setThemeOverride(isLightColorTheme(baseTheme) ? baseTheme : "light");
    }
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSlug || lockedUntil != null) return;
    if (!unlockPassword.trim()) {
      setUnlockErr("Enter the access password.");
      return;
    }
    setUnlockErr(null);
    setUnlocking(true);
    try {
      const res = await fetch(`/api/v1/public/status/${activeSlug}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ password: unlockPassword }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const message = body?.error ? String(body.error) : "";
        if (res.status === 429) {
          const minutes = message.match(/in (\d+) minute/);
          const secs =
            typeof body?.retry_after_secs === "number"
              ? body.retry_after_secs
              : minutes
                ? Number(minutes[1]) * 60
                : null;
          if (secs != null) {
            const now = Date.now();
            setLockNow(now);
            setLockedUntil(now + secs * 1000);
          }
        }
        setUnlockErr(message ? capitalize(message.replace(/\.?$/, ".")) : "That password is not correct.");
        return;
      }
      setUnlockPassword("");
      await fetchBySlug(activeSlug);
    } catch {
      setUnlockErr("Could not reach the server. Check your connection and try again.");
    } finally {
      setUnlocking(false);
    }
  };

  const handleSubscribe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSlug) return;
    const target = subMode === "webhook" ? webhookUrl.trim() : email.trim();
    if (subMode === "email" && !/^\S+@\S+\.\S+$/.test(target)) {
      setSubErr("Enter an email address like name@company.com.");
      return;
    }
    if (subMode === "webhook" && !/^https?:\/\/\S+$/i.test(target)) {
      setSubErr("Enter a full URL that starts with https://");
      return;
    }
    setSubErr(null);
    setSubmitting(true);
    try {
      const payload =
        subMode === "webhook"
          ? { subscriber_type: "webhook", webhook_url: target, webhook_secret: webhookSecret.trim() || undefined }
          : { subscriber_type: "email", email: target };
      const res = await api<{ subscribed?: boolean; verification_required?: boolean }>(
        `/api/v1/public/status/${activeSlug}/subscribe`,
        { method: "POST", body: JSON.stringify(payload) },
      );
      if (!res?.subscribed) {
        setSubErr("The server did not confirm the subscription. Try again.");
        return;
      }
      setSubscribedTo(target);
      setConfirmPending(res.verification_required === true);
      setEmail("");
      setWebhookUrl("");
      setWebhookSecret("");
    } catch (e) {
      setSubErr(
        e instanceof Error ? `${capitalize(e.message.replace(/\.$/, ""))}.` : "Could not subscribe. Try again.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const chooseMode = (mode: "email" | "webhook") => {
    setSubMode(mode);
    setSubscribedTo(null);
    setSubErr(null);
  };

  const jumpTo = (id: string, focusId?: string) => {
    const section = document.getElementById(id);
    if (!section) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    section.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
    const field = (focusId && document.getElementById(focusId)) || section;
    field?.focus({ preventScroll: true });
  };
  const jumpToSubscribe = () =>
    jumpTo(`${uid}-subscribe`, subscribedTo ? `${uid}-subscribe-title` : subMode === "webhook" ? "sub-webhook-url" : "sub-email");

  /* ---------- error ---------- */
  if (err) {
    const copy: Record<LoadError, { title: string; body: string }> = {
      not_found: {
        title: "Status page not found",
        body: "The link may be mistyped, or this page is no longer published. Check the address with the team that shared it.",
      },
      unauthorized: {
        title: "This status page is private",
        body: "You don't have access to this page. Ask the team that runs this service for a link or password.",
      },
      network: {
        title: "We couldn't load this status page",
        body: "The server did not respond. Check your connection and try again.",
      },
    };
    const c = copy[err];
    return (
      <div className="ps-root flex flex-col items-center justify-center gap-8 px-4 py-12">
        <main className="pg-enter w-full max-w-[440px] text-center">
          <span className="pg-empty__icon mx-auto" aria-hidden="true">
            {err === "network" ? (
              <RefreshCw className="h-5 w-5" />
            ) : err === "unauthorized" ? (
              <Lock className="h-5 w-5" />
            ) : (
              <SearchX className="h-5 w-5" />
            )}
          </span>
          <h1 className="mt-5 text-[24px] font-medium leading-tight tracking-[-0.025em]">{c.title}</h1>
          <p className="mx-auto mt-2 max-w-[44ch] text-[15px] leading-relaxed" style={{ color: "var(--p-muted)" }}>
            {c.body}
          </p>
          {err === "not_found" && routeSlug && (
            <p className="mt-4 text-[13px]" style={{ color: "var(--p-muted)" }}>
              Address: <span className="pg-chip">/status/{routeSlug}</span>
            </p>
          )}
          {err === "network" && routeSlug && (
            <button
              type="button"
              disabled={retrying}
              className="pg-btn pg-btn--primary mt-6"
              onClick={async () => {
                setRetrying(true);
                await fetchBySlug(routeSlug);
                setRetrying(false);
              }}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>{retrying ? "Retrying" : "Try again"}</span>
            </button>
          )}
        </main>
        <footer className="text-[13px]" style={{ color: "var(--p-muted)" }}>
          <PoweredBy />
        </footer>
      </div>
    );
  }

  /* ---------- password gate ---------- */
  if (locked && !data) {
    const gateStyle = locked.accent_color
      ? ({ "--p-accent": locked.accent_color, "--p-action": locked.accent_color } as React.CSSProperties)
      : undefined;
    const lockSecs = lockedUntil != null ? Math.max(0, Math.ceil((lockedUntil - lockNow) / 1000)) : 0;
    const lockText =
      lockedUntil != null
        ? `Too many failed attempts. Try again in ${Math.floor(lockSecs / 60)}:${String(lockSecs % 60).padStart(2, "0")}.`
        : null;
    const errText = lockText ?? unlockErr;

    return (
      <div data-theme={themeAttr} className="ps-root flex flex-col items-center justify-center gap-8 px-4 py-12" style={gateStyle}>
        <main className="pg-enter pg-panel w-full max-w-[420px] px-6 py-8 sm:px-8">
          <div className="flex flex-col items-center text-center">
            {locked.logo_url ? (
              <img src={locked.logo_url} alt={`${locked.title} logo`} className="h-10 w-10 rounded-[var(--r-md)] object-contain" />
            ) : (
              <BrandMark size={36} />
            )}
            <h1 className="mt-4 text-[22px] font-medium leading-tight tracking-[-0.025em] [text-wrap:balance]">
              {locked.title}
            </h1>
            <p className="mt-2 inline-flex items-center gap-1.5 text-[13px]" style={{ color: "var(--p-muted)" }}>
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Protected status page
            </p>
            <p className="mt-4 text-[14px] leading-relaxed [text-wrap:pretty]" style={{ color: "var(--p-muted)" }}>
              {locked.description
                ? locked.description
                : `Enter the access password to see live status and incident history for ${locked.title}.`}
            </p>
          </div>

          <form onSubmit={handleUnlock} noValidate className="mt-6 space-y-4">
            <div>
              <label htmlFor="sp-unlock-pw" className="pg-label">
                Access password
              </label>
              <div className="relative">
                <input
                  id="sp-unlock-pw"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  autoFocus
                  value={unlockPassword}
                  onChange={(e) => {
                    setUnlockPassword(e.target.value);
                    if (unlockErr && lockedUntil == null) setUnlockErr(null);
                  }}
                  aria-invalid={errText ? true : undefined}
                  aria-describedby={errText ? "sp-unlock-err" : undefined}
                  className="pg-input pr-12"
                  style={errText ? { borderColor: "var(--st-down)" } : undefined}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  className="pg-icon-btn absolute top-1/2 right-1 -translate-y-1/2"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                </button>
              </div>
              {errText && (
                <p id="sp-unlock-err" role={lockedUntil != null ? undefined : "alert"} className="pg-field-error mt-1.5">
                  {errText}
                </p>
              )}
            </div>

            <button type="submit" disabled={unlocking || lockedUntil != null} className="pg-btn pg-btn--primary w-full">
              <Lock className="h-4 w-4" aria-hidden="true" />
              <span>{unlocking ? "Checking password" : "Unlock status page"}</span>
            </button>
          </form>
        </main>
        {(locked.footer_text || !locked.hide_powered_by) && (
          <footer className="flex flex-col items-center gap-2 text-center text-[13px]" style={{ color: "var(--p-muted)" }}>
            {locked.footer_text && <p>{locked.footer_text}</p>}
            {!locked.hide_powered_by && <PoweredBy />}
          </footer>
        )}
      </div>
    );
  }

  /* ---------- loading ---------- */
  if (!data) {
    return (
      <div className="ps-root">
        <div role="status" aria-live="polite" className="sr-only">
          Loading status page
        </div>
        <div aria-hidden="true">
          <div className="border-b" style={{ borderColor: "var(--p-line)" }}>
            <div className="ps-wrap flex max-w-[1184px] items-center justify-between gap-4 py-5">
              <div className="flex items-center gap-3">
                <div className="pg-skeleton h-8 w-8" />
                <div className="space-y-2">
                  <div className="pg-skeleton h-4 w-48" />
                  <div className="pg-skeleton h-3 w-64 max-w-[50vw]" />
                </div>
              </div>
              <div className="pg-skeleton h-9 w-40" />
            </div>
          </div>
          <div className="pg-skeleton h-24 w-full" style={{ borderRadius: 0 }} />
          <div className="ps-wrap ps-board max-w-[1184px] pb-8 pt-4">
            <div className="space-y-4">
              {[5, 3].map((rows, s) => (
                <div key={s} className="pg-panel">
                  <div className="border-b px-4 py-3" style={{ borderColor: "var(--p-line)" }}>
                    <div className="pg-skeleton h-4 w-40" />
                  </div>
                  {Array.from({ length: rows }).map((_, r) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: static placeholder rows
                    <div key={r} className="flex items-center gap-4 px-4 py-3">
                      <div className="pg-skeleton h-3.5 w-32" />
                      <div className="pg-skeleton h-6 flex-1" />
                      <div className="pg-skeleton h-3.5 w-12" />
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <div className="space-y-3">
              <div className="pg-skeleton h-3 w-24" />
              <div className="pg-skeleton h-28 w-full" />
              <div className="pg-skeleton h-40 w-full" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  /* ---------- loaded ---------- */
  const precision = Math.max(0, Math.min(6, data.uptime_precision ?? 2));
  const layout: Layout = (
    ["classic", "signal", "flat", "spark"].includes(data.layout_theme) ? data.layout_theme : "classic"
  ) as Layout;
  const barStyle = data.bar_style || "bars";
  const barDays = data.bar_days || 90;
  const width = LAYOUT_WIDTH[layout];
  const nowMs = Date.now();

  // The API also returns windows that ended in the last 7 days: label them as completed and
  // list in-progress first, then upcoming (soonest first), then completed (latest first).
  const maintenances: Maint[] = data.maintenances
    .map((mw) => {
      const state: MaintenanceState =
        new Date(mw.ends_at).getTime() <= nowMs
          ? "completed"
          : new Date(mw.starts_at).getTime() <= nowMs
            ? "live"
            : "scheduled";
      return { mw, state };
    })
    .sort((a, b) => {
      if (a.state !== b.state) return MAINT_RANK[a.state] - MAINT_RANK[b.state];
      const diff = new Date(a.mw.starts_at).getTime() - new Date(b.mw.starts_at).getTime();
      return a.state === "completed" ? -diff : diff;
    });
  const liveMaint = maintenances.filter((m) => m.state === "live");

  const summary = deriveSummary(data, liveMaint);
  const tone = TONE_COLOR[summary.tone];

  // Use structured sections from API (falling back to grouping components if needed)
  const sections: PublicSectionItem[] =
    data.sections && data.sections.length > 0
      ? data.sections
      : Object.entries(
          data.components.reduce<Record<string, PublicComponentItem[]>>((acc, comp) => {
            acc[comp.group_name] = acc[comp.group_name] || [];
            acc[comp.group_name].push(comp);
            return acc;
          }, {}),
        ).map(([name, components], idx) => ({
          id: null,
          name,
          sort_order: idx,
          collapsible: data.sections_collapsible_default ?? true,
          collapsed_by_default: data.sections_collapsed_default ?? false,
          overall_status: "operational",
          uptime_pct: null,
          components,
        }));

  const toggleSection = (key: string) => {
    setCollapsedSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const accentStyle = data.accent_color
    ? ({ "--p-accent": data.accent_color, "--p-action": data.accent_color } as React.CSSProperties)
    : undefined;

  const barProps = { barStyle, barDays, precision };
  const showFeeds = !data.password_protected && !data.preview;
  const hasComponents = sections.length > 0 && data.components.length > 0;
  const badgeHref = `/status/${data.slug}/badge.svg`;
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  /* ---------- header ---------- */
  const feedItems: MenuEntry[] = [
    { label: "RSS feed", icon: Rss, href: `/status/${data.slug}/rss.xml` },
    { label: "JSON summary", icon: Braces, href: `/status/${data.slug}/summary.json` },
    { label: "Status badge (SVG)", icon: Image, href: badgeHref },
    { separator: true },
    { label: "Badge embed code", icon: Code, onSelect: () => jumpTo(`${uid}-badge`, `${uid}-badge-title`) },
  ];

  const themeToggle = (
    <button
      type="button"
      onClick={toggleLightDark}
      aria-label="Dark mode"
      aria-pressed={!currentlyLight}
      title={currentlyLight ? "Switch to dark mode" : "Switch to light mode"}
      className="pg-icon-btn shrink-0 border"
      style={{ borderColor: "var(--p-line-strong)" }}
    >
      {currentlyLight ? <Moon className="h-4 w-4" aria-hidden="true" /> : <Sun className="h-4 w-4" aria-hidden="true" />}
    </button>
  );

  const subscribeButton = !data.preview && (
    <button
      type="button"
      onClick={jumpToSubscribe}
      className={`pg-btn ${layout === "flat" ? "pg-btn--secondary" : "pg-btn--primary"} min-w-0 flex-1 sm:flex-none`}
    >
      <Bell className="h-4 w-4" aria-hidden="true" />
      <span>Subscribe to updates</span>
    </button>
  );

  const feedsMenu = (extra = "") =>
    showFeeds && (
      <span className={extra}>
        <Menu label="Feeds" items={feedItems} align="end" minWidth={230} triggerClassName="pg-btn pg-btn--secondary">
          <Rss className="h-4 w-4" aria-hidden="true" />
          <span className="max-sm:sr-only">Feeds</span>
          <ChevronDown className="h-3.5 w-3.5 max-sm:hidden" aria-hidden="true" style={{ color: "var(--p-muted)" }} />
        </Menu>
      </span>
    );

  const inlineFeeds = showFeeds && (
    <nav aria-label="Feeds" className="hidden items-center gap-1 lg:flex">
      {[
        { label: "RSS", icon: Rss, href: `/status/${data.slug}/rss.xml` },
        { label: "JSON", icon: Braces, href: `/status/${data.slug}/summary.json` },
      ].map((f) => (
        <a key={f.label} href={f.href} target="_blank" rel="noreferrer" className="pg-btn pg-btn--compact" style={{ background: "transparent" }}>
          <f.icon className="h-3.5 w-3.5" aria-hidden="true" />
          {f.label}
        </a>
      ))}
      <button
        type="button"
        onClick={() => jumpTo(`${uid}-badge`, `${uid}-badge-title`)}
        className="pg-btn pg-btn--compact"
        style={{ background: "transparent" }}
      >
        <Image className="h-3.5 w-3.5" aria-hidden="true" />
        Badge
      </button>
      <span className="mx-1 h-5 w-px" style={{ backgroundColor: "var(--p-line-strong)" }} aria-hidden="true" />
    </nav>
  );

  const logo = (size: number) =>
    data.logo_url ? (
      <img
        src={data.logo_url}
        alt={`${data.title} logo`}
        className="shrink-0 rounded-[var(--r-md)] object-contain"
        style={{ width: size, height: size }}
      />
    ) : (
      <BrandMark size={size} />
    );

  const privateChip = data.password_protected && (
    <span className="pg-chip">
      <Lock className="h-3 w-3" aria-hidden="true" />
      Private
    </span>
  );

  const actions = (
    <div className="flex w-full items-center gap-2 sm:w-auto sm:shrink-0">
      {layout === "classic" && inlineFeeds}
      {feedsMenu(layout === "classic" ? "lg:hidden" : "")}
      {themeToggle}
      {subscribeButton}
    </div>
  );

  let header: ReactNode;
  if (layout === "flat") {
    const today = new Date(nowMs).toLocaleDateString(undefined, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
    header = (
      <header className={`ps-wrap ${width} pt-6`}>
        <div className="flex flex-col gap-4 pb-4 md:flex-row md:items-center md:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            {logo(32)}
            <h1 className="min-w-0 text-[24px] font-medium leading-tight tracking-[-0.025em] sm:text-[30px]">{data.title}</h1>
            {privateChip}
          </div>
          {actions}
        </div>
        <div
          className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t py-2 text-[13px]"
          style={{ borderColor: "var(--p-line-strong)", color: "var(--p-muted)" }}
        >
          <span>{today}</span>
          {data.description && <span className="hidden max-w-[52ch] truncate md:inline">{data.description}</span>}
          <span>
            Times in UTC, updated <Clock iso={data.updated_at} />
          </span>
        </div>
        <div className="ps-rule-double" />
      </header>
    );
  } else if (layout === "spark") {
    header = (
      <header className={`ps-wrap ${width} pt-8 pb-2`}>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            {logo(36)}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-[22px] font-medium leading-tight tracking-[-0.02em]">{data.title}</h1>
                {privateChip}
              </div>
              {data.description && (
                <p className="mt-0.5 text-[13px] [text-wrap:pretty]" style={{ color: "var(--p-muted)" }}>
                  {data.description}
                </p>
              )}
            </div>
          </div>
          {actions}
        </div>
      </header>
    );
  } else {
    const compact = layout === "signal";
    header = (
      <header className="border-b" style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-pane)" }}>
        <div
          className={`ps-wrap ${width} flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between ${compact ? "py-3" : "py-4"}`}
        >
          <div className="flex min-w-0 items-center gap-3">
            {logo(compact ? 28 : 34)}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className={`${compact ? "text-[18px]" : "text-[20px]"} font-medium leading-tight tracking-[-0.02em]`}>
                  {data.title}
                </h1>
                {privateChip}
              </div>
              {data.description && (
                <p className="mt-0.5 max-w-[70ch] text-[13px] [text-wrap:pretty]" style={{ color: "var(--p-muted)" }}>
                  {data.description}
                </p>
              )}
            </div>
          </div>
          {actions}
        </div>
      </header>
    );
  }

  const counts = (
    <>
      <span className="pg-num">{summary.up}</span> of <span className="pg-num">{summary.active}</span> components up
    </>
  );

  /* ---------- incidents + maintenance ---------- */
  const sevWord = (inc: PublicIncident) => (
    <StateWord state={TONE_STATE[severityTone(inc.severity)]} label={severityLabel(inc.severity)} />
  );

  const maintWord = (state: MaintenanceState) => (
    <StateWord state={state === "completed" ? "up" : "maintenance"} label={MAINT_LABEL[state]} />
  );

  const panelHeading = (id: string, text: string, count?: number) => (
    <div className="mb-2 flex items-center gap-2">
      <h2 id={id} className="text-[15px] font-medium">
        {text}
      </h2>
      {count != null && count > 0 && (
        <span className="pg-chip" aria-label={`${count} total`}>
          {count}
        </span>
      )}
      <span className="h-px flex-1" style={{ backgroundColor: "var(--p-line)" }} aria-hidden="true" />
    </div>
  );

  /** Board timeline card: state colour on the left edge. */
  const boardIncident = (inc: PublicIncident) => {
    const t = TONE_COLOR[severityTone(inc.severity)];
    return (
      <li key={inc.id}>
        <article
          aria-labelledby={`${uid}-inc-${inc.id}`}
          className="pg-panel px-4 py-3.5"
          style={{ borderLeft: `3px solid ${t.color}` }}
        >
          <h3 id={`${uid}-inc-${inc.id}`} className="text-[14px] font-medium leading-snug">
            {inc.title}
          </h3>
          <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px]" style={{ color: "var(--p-muted)" }}>
            {sevWord(inc)}
            <Clock iso={inc.started_at} prefix="since " />
          </p>
          <div className="mt-2.5 border-t pt-2.5 text-[13.5px] leading-relaxed" style={{ borderColor: "var(--p-line)" }}>
            <p className="font-medium">{capitalize(inc.status)}</p>
            {inc.cause && <Cause text={inc.cause} className="mt-0.5" />}
          </div>
        </article>
      </li>
    );
  };

  const boardMaintenance = ({ mw, state }: Maint) => (
    <li key={mw.id}>
      <article
        className="pg-panel px-4 py-3.5"
        style={{ borderLeft: `3px solid ${state === "completed" ? "var(--p-line-strong)" : "var(--st-info)"}` }}
      >
        <h3 className="text-[14px] font-medium leading-snug">{mw.title}</h3>
        <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px]" style={{ color: "var(--p-muted)" }}>
          {maintWord(state)}
          <span className="pg-num" title={`${formatDateTime(mw.starts_at)} to ${formatDateTime(mw.ends_at)}`}>
            {utcWindow(mw.starts_at, mw.ends_at)}
          </span>
        </p>
        {mw.description && (
          <Cause text={mw.description} className="mt-2 text-[13.5px] leading-relaxed" style={{ color: "var(--p-muted)" }} />
        )}
      </article>
    </li>
  );

  /** Same-titled incidents on one day (a flapping check) collapse into one entry. */
  const pastDay = (incs: PastIncident[]) => {
    const groups = new Map<string, PastIncident[]>();
    for (const inc of incs) groups.set(inc.title, [...(groups.get(inc.title) ?? []), inc]);
    return [...groups.values()].map((g) => {
      if (g.length === 1) return pastLine(g[0]);
      const longest = Math.max(
        ...g.map((i) => (i.resolved_at ? new Date(i.resolved_at).getTime() - new Date(i.started_at).getTime() : 0)),
      );
      return (
        <details key={g[0].id} className="min-w-0">
          <summary className="cursor-pointer list-none text-[14px] font-medium leading-snug [&::-webkit-details-marker]:hidden">
            {g[0].title}
            <span className="font-normal" style={{ color: "var(--p-muted)" }}>
              , {g.length} times{longest > 0 ? `, longest ${formatDuration(longest)}` : ""}
            </span>
            <ChevronDown className="ml-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden="true" style={{ color: "var(--p-muted)" }} />
          </summary>
          <div className="mt-2 space-y-2.5 border-l pl-3">{g.map(pastLine)}</div>
        </details>
      );
    });
  };

  const pastLine = (inc: PastIncident) => (
    <div key={inc.id} className="min-w-0">
      <h3 className="text-[14px] font-medium leading-snug">{inc.title}</h3>
      {inc.cause && <Cause text={inc.cause} className="mt-0.5 text-[13px] leading-relaxed" style={{ color: "var(--p-muted)" }} />}
      <p className="mt-1 text-[13px]">
        <StateWord state="up" label={resolvedAfter(inc)} />
      </p>
    </div>
  );

  /* ---------- subscribe ---------- */
  const fieldErrId = `${uid}-sub-err`;
  const subscribeForm = (
    <div className="min-w-0 space-y-3">
      <div className="pg-segmented" role="group" aria-label="Delivery method">
        <button type="button" className="pg-segmented__item" aria-pressed={subMode === "email"} onClick={() => chooseMode("email")}>
          <Mail className="h-4 w-4" aria-hidden="true" />
          Email
        </button>
        <button type="button" className="pg-segmented__item" aria-pressed={subMode === "webhook"} onClick={() => chooseMode("webhook")}>
          <Webhook className="h-4 w-4" aria-hidden="true" />
          Webhook
        </button>
      </div>

      {subscribedTo ? (
        <div
          role="status"
          className="rounded-[var(--r-md)] border px-4 py-3 text-[14px] leading-relaxed"
          style={{ borderColor: "var(--st-up-line)", backgroundColor: "var(--st-up-bg)" }}
        >
          <p className="flex items-start gap-2 [overflow-wrap:anywhere]">
            <CircleCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" style={{ color: "var(--st-up)" }} />
            <span>
              {confirmPending
                ? `Check your inbox. We sent a confirmation link to ${subscribedTo}; updates start once you confirm.`
                : subMode === "webhook"
                  ? `You're subscribed. Incident events will be posted to ${subscribedTo}.`
                  : `You're subscribed. We'll email ${subscribedTo} about new and updated incidents.`}
            </span>
          </p>
          <button type="button" className="pg-link mt-2 ml-6" onClick={() => setSubscribedTo(null)}>
            {subMode === "webhook" ? "Add another webhook" : "Subscribe another address"}
          </button>
        </div>
      ) : subMode === "email" ? (
        <form onSubmit={handleSubscribe} noValidate className="space-y-2">
          <label htmlFor="sub-email" className="pg-label">
            Email address
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="sub-email"
              type="email"
              autoComplete="email"
              inputMode="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (subErr) setSubErr(null);
              }}
              placeholder="name@company.com"
              aria-invalid={subErr ? true : undefined}
              aria-describedby={subErr ? fieldErrId : undefined}
              className="pg-input min-w-0 flex-1"
              style={subErr ? { borderColor: "var(--st-down)" } : undefined}
            />
            <button type="submit" disabled={submitting} className="pg-btn pg-btn--primary shrink-0">
              <span>{submitting ? "Subscribing" : "Subscribe by email"}</span>
              <ArrowGlyph />
            </button>
          </div>
          {subErr && (
            <p id={fieldErrId} role="alert" className="pg-field-error">
              {subErr}
            </p>
          )}
        </form>
      ) : (
        <form onSubmit={handleSubscribe} noValidate className="space-y-3">
          <div>
            <label htmlFor="sub-webhook-url" className="pg-label">
              Webhook URL
            </label>
            <input
              id="sub-webhook-url"
              type="url"
              inputMode="url"
              value={webhookUrl}
              onChange={(e) => {
                setWebhookUrl(e.target.value);
                if (subErr) setSubErr(null);
              }}
              placeholder="https://ops.example.com/uptime-events"
              aria-invalid={subErr ? true : undefined}
              aria-describedby={subErr ? fieldErrId : undefined}
              className="pg-input font-mono"
              style={subErr ? { borderColor: "var(--st-down)" } : undefined}
            />
            {subErr && (
              <p id={fieldErrId} role="alert" className="pg-field-error mt-1.5">
                {subErr}
              </p>
            )}
          </div>
          <div>
            <label htmlFor="sub-webhook-secret" className="pg-label">
              Signing secret (optional)
            </label>
            <input
              id="sub-webhook-secret"
              type="text"
              autoComplete="off"
              value={webhookSecret}
              onChange={(e) => setWebhookSecret(e.target.value)}
              aria-describedby={`${uid}-secret-hint`}
              className="pg-input font-mono"
            />
            <p id={`${uid}-secret-hint`} className="pg-hint mt-1.5">
              Used to sign each request in the X-Uptime-Signature header (HMAC).
            </p>
          </div>
          <button type="submit" disabled={submitting} className="pg-btn pg-btn--primary w-full sm:w-auto">
            <span>{submitting ? "Subscribing" : "Add webhook"}</span>
            <ArrowGlyph />
          </button>
        </form>
      )}
    </div>
  );

  const subscribeIntro = (titleClass: string) => (
    <div>
      <h2 id={`${uid}-subscribe-title`} tabIndex={-1} className={titleClass}>
        {layout === "flat" ? "Hear about incidents first" : "Subscribe to updates"}
      </h2>
      <p className="mt-1.5 max-w-[46ch] text-[14px] leading-relaxed" style={{ color: "var(--p-muted)" }}>
        Get a message when an incident on {data.title} opens, changes or is resolved. Webhooks receive signed JSON.
      </p>
    </div>
  );

  /* ---------- badge ---------- */
  const markdown = `[![${data.title} status](${origin}${badgeHref})](${origin}/status/${data.slug})`;
  const html = `<a href="${origin}/status/${data.slug}"><img src="${origin}${badgeHref}" alt="${data.title} status"></a>`;
  const badgeBlock = (titleClass: string) =>
    showFeeds && (
      <div id={`${uid}-badge`} className="min-w-0 space-y-3">
        <div>
          <h2 id={`${uid}-badge-title`} tabIndex={-1} className={titleClass}>
            Status badge
          </h2>
          <p className="mt-1.5 text-[14px] leading-relaxed" style={{ color: "var(--p-muted)" }}>
            Show the live state of this page in a README or help centre.
          </p>
        </div>
        <img src={badgeHref} alt={`${data.title} status badge`} height={20} className="h-5 w-auto" />
        {[
          { label: "Markdown", value: markdown },
          { label: "HTML", value: html },
        ].map((s) => (
          <div key={s.label} className="min-w-0">
            <p className="pg-label">{s.label}</p>
            <div className="flex items-center gap-2">
              <code className="ps-code min-w-0 flex-1">{s.value}</code>
              <CopyButton value={s.value} label={`Copy ${s.label} badge code`} />
            </div>
          </div>
        ))}
      </div>
    );

  /* ---------- footer ---------- */
  const footer =
    data.footer_text || !data.hide_powered_by ? (
      <footer className={`ps-wrap ${width} pb-10`}>
        <div
          className="flex flex-col gap-3 border-t pt-5 text-[13px] sm:flex-row sm:items-center sm:justify-between"
          style={{ borderColor: "var(--p-line)", color: "var(--p-muted)" }}
        >
          {!data.hide_powered_by && <PoweredBy />}
          {data.footer_text && <p>{data.footer_text}</p>}
        </div>
      </footer>
    ) : null;

  const emptyComponents = (
    <div className="pg-panel">
      <EmptyState icon={Activity} title="No components published yet">
        This page does not list any services yet. Live status and uptime history will appear here once the team adds them.
      </EmptyState>
    </div>
  );

  const sectionInfo = (sec: PublicSectionItem, idx: number) => {
    const key = sec.id ?? sec.name;
    return {
      key,
      collapsed: sec.collapsible && !!collapsedSections[key],
      panelId: `${uid}-section-${idx}`,
      state: sectionState(sec),
      toggle: () => toggleSection(key),
    };
  };


  /* =====================================================================
   * Board (classic)
   * ===================================================================== */
  const renderBoard = () => {
    const quietLog = buildDayLog(data.recent_incidents, 30, 0, nowMs);
    return (
      <>
        <section
          aria-label="Current status"
          className="ps-band"
          style={{ "--ps-tone": tone.color, "--ps-tone-line": tone.line } as React.CSSProperties}
        >
          <div className={`ps-wrap ${width} flex flex-col gap-3 py-6 md:flex-row md:items-center md:justify-between md:gap-8`}>
            <div className="flex min-w-0 items-start gap-3.5">
              <span className="mt-2">
                <StatusGlyph state={summary.state} size={14} />
              </span>
              <div className="min-w-0">
                <p className="text-[22px] font-medium leading-tight tracking-[-0.025em] [text-wrap:balance] sm:text-[26px]">
                  {summary.sentence}
                </p>
                {summary.detail && (
                  <p className="mt-1.5 max-w-[78ch] text-[14px] leading-relaxed [text-wrap:pretty]">{summary.detail}</p>
                )}
              </div>
            </div>
            <div className="shrink-0 pl-7 text-[13px] md:pl-0 md:text-right" style={{ color: "var(--p-muted)" }}>
              <p className="pg-num text-[22px] leading-tight" style={{ color: "var(--p-ink)" }}>
                {summary.up} of {summary.active}
              </p>
              <p>
                components up, updated <Clock iso={data.updated_at} />
              </p>
            </div>
          </div>
        </section>

        <div className={`ps-wrap ${width} ps-board py-6`}>
          <div className="min-w-0 space-y-4">
            {hasComponents && (
              <p aria-hidden="true" className="flex justify-between text-[12px] md:pl-[16.5rem] md:pr-[5.5rem]" style={{ color: "var(--p-muted)" }}>
                <span>
                  <span className="pg-num">{barDays}</span> days ago
                </span>
                <span>Today</span>
              </p>
            )}
            {!hasComponents
              ? emptyComponents
              : sections.map((sec, idx) => {
                  const s = sectionInfo(sec, idx);
                  return (
                    <section key={s.key} className="pg-panel" style={{ overflow: "visible" }}>
                      <SectionHeader
                        sec={sec}
                        state={s.state}
                        collapsed={s.collapsed}
                        onToggle={s.toggle}
                        panelId={s.panelId}
                        className={`px-4 py-1.5 ${s.collapsed ? "" : "border-b"}`}
                        titleClassName="text-[15px] font-medium"
                        meta={
                          <>
                            <span className="hidden text-[13px] sm:inline" style={{ color: "var(--p-muted)" }}>
                              {PUBLIC_LABEL[s.state]}
                            </span>
                            {sec.uptime_pct != null && <UptimeValue value={sec.uptime_pct} precision={precision} />}
                          </>
                        }
                      />
                      <ul id={s.panelId} hidden={s.collapsed} aria-label={`${sec.name} components`}>
                        {sec.components.map((c) => {
                          const st = uiState(c.status);
                          return (
                            <li key={c.monitor_id} className="ps-comp-row border-b last:border-b-0" style={{ borderColor: "var(--p-line)" }}>
                              <div className="ps-area-name flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5">
                                <StatusGlyph state={st} />
                                <span className="min-w-0 truncate text-[14px] font-medium">{c.name}</span>
                                {st !== "up" && <StateWord state={st} className="text-[12.5px]" />}
                                {st === "up" && <span className="sr-only">{PUBLIC_LABEL.up}</span>}
                              </div>
                              <div className="ps-area-bars">
                                <UptimeBars bars={c.daily_bars} label={c.name} height={22} {...barProps} />
                              </div>
                              <div className="ps-area-pct">
                                <UptimeValue value={c.uptime_90d} precision={precision} />
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  );
                })}

            {(!data.preview || showFeeds) && (
              <div className="pg-panel grid grid-cols-1 items-start md:grid-cols-2">
                {!data.preview && (
                  <section id={`${uid}-subscribe`} aria-labelledby={`${uid}-subscribe-title`} className="space-y-4 p-5">
                    {subscribeIntro("text-[15px] font-medium")}
                    {subscribeForm}
                  </section>
                )}
                {showFeeds && (
                  <section
                    aria-labelledby={`${uid}-badge-title`}
                    className="border-t p-5 md:self-stretch md:border-t-0 md:border-l"
                    style={{ borderColor: "var(--p-line)" }}
                  >
                    {badgeBlock("text-[15px] font-medium")}
                  </section>
                )}
              </div>
            )}
          </div>

          <aside className="ps-board__aside min-w-0 space-y-4" aria-label="Incidents and maintenance">
            {data.active_incidents.length > 0 && (
              <section aria-labelledby={`${uid}-active`}>
                {panelHeading(`${uid}-active`, "Open incidents", data.active_incidents.length)}
                <ul className="space-y-2.5">{data.active_incidents.map(boardIncident)}</ul>
              </section>
            )}
            {maintenances.length > 0 && (
              <section aria-labelledby={`${uid}-maint`}>
                {panelHeading(`${uid}-maint`, "Maintenance")}
                <ul className="space-y-2.5">{maintenances.map(boardMaintenance)}</ul>
              </section>
            )}
            <section aria-labelledby={`${uid}-history`}>
              {panelHeading(`${uid}-history`, "Past incidents, last 30 days")}
              <ol className="pg-panel">
                {quietLog.map((e) => (
                  <li
                    key={e.kind === "day" ? e.day : e.from}
                    className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3 border-b px-4 py-2.5 last:border-b-0"
                    style={{ borderColor: "var(--p-line)" }}
                  >
                    <span className="pg-num pt-px text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                      {e.kind === "day" ? dayShort(e.day) : quietLabel(e.from, e.to)}
                    </span>
                    {e.kind === "quiet" || e.incidents.length === 0 ? (
                      <span className="text-[13px]" style={{ color: "var(--p-muted)" }}>
                        No incidents
                      </span>
                    ) : (
                      <div className="space-y-2.5">{pastDay(e.incidents)}</div>
                    )}
                  </li>
                ))}
              </ol>
            </section>
          </aside>
        </div>
      </>
    );
  };

  /* =====================================================================
   * Rows (signal)
   * ===================================================================== */
  const renderRows = () => (
    <div className={`ps-wrap ${width} space-y-5 py-5`}>
      <section
        aria-label="Current status"
        className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[var(--r-md)] border px-4 py-2.5"
        style={{ borderColor: tone.line, backgroundColor: tone.bg }}
      >
        <p className="inline-flex items-center gap-2 text-[15px] font-medium">
          <StatusGlyph state={summary.state} size={12} />
          {summary.short}
        </p>
        <p className="text-[13px]" style={{ color: "var(--p-muted)" }}>
          {counts}
        </p>
        <p className="text-[13px] sm:ml-auto" style={{ color: "var(--p-muted)" }}>
          Updated <Clock iso={data.updated_at} />
        </p>
        {summary.tone !== "up" && summary.detail && <p className="sr-only">{summary.sentence} {summary.detail}</p>}
      </section>

      {(data.active_incidents.length > 0 || maintenances.length > 0) && (
        <section aria-label="Incidents and maintenance" className="pg-panel">
          <ul>
            {data.active_incidents.map((inc) => (
              <li key={inc.id} className="flex flex-col gap-1 border-b px-4 py-2.5 last:border-b-0 sm:flex-row sm:items-baseline sm:gap-4" style={{ borderColor: "var(--p-line)" }}>
                <span className="w-[9.5rem] shrink-0 text-[13px]">{sevWord(inc)}</span>
                <div className="min-w-0 flex-1">
                  <h3 id={`${uid}-inc-${inc.id}`} className="text-[14px] font-medium">
                    {inc.title}
                    <span className="ml-2 text-[13px] font-normal" style={{ color: "var(--p-muted)" }}>
                      {capitalize(inc.status)}
                    </span>
                  </h3>
                  {inc.cause && <Cause text={inc.cause} className="text-[13px]" style={{ color: "var(--p-muted)" }} />}
                </div>
                <span className="shrink-0 text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                  <Clock iso={inc.started_at} prefix="since " />
                </span>
              </li>
            ))}
            {maintenances.map(({ mw, state }) => (
              <li key={mw.id} className="flex flex-col gap-1 border-b px-4 py-2.5 last:border-b-0 sm:flex-row sm:items-baseline sm:gap-4" style={{ borderColor: "var(--p-line)" }}>
                <span className="w-[9.5rem] shrink-0 text-[13px]">{maintWord(state)}</span>
                <div className="min-w-0 flex-1">
                  <h3 className="text-[14px] font-medium">{mw.title}</h3>
                  {mw.description && <Cause text={mw.description} className="text-[13px]" style={{ color: "var(--p-muted)" }} />}
                </div>
                <span className="pg-num shrink-0 text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                  {utcWindow(mw.starts_at, mw.ends_at)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!hasComponents ? (
        emptyComponents
      ) : (
        <section aria-label="Components" className="pg-panel" style={{ overflow: "visible" }}>
          <div
            className="hidden items-center gap-x-[10px] border-b px-[14px] text-[12px] md:grid md:grid-cols-[12px_minmax(0,1fr)_4.5rem_minmax(0,18rem)_7.5rem]"
            style={{ borderColor: "var(--p-line)", color: "var(--p-muted)", height: 30 }}
            aria-hidden="true"
          >
            <span />
            <span>Component</span>
            <span className="text-right">Uptime</span>
            <span>
              Last <span className="pg-num">{barDays}</span> days
            </span>
            <span className="text-right">State</span>
          </div>
          {sections.map((sec, idx) => {
            const s = sectionInfo(sec, idx);
            return (
              <div key={s.key}>
                <SectionHeader
                  sec={sec}
                  state={s.state}
                  collapsed={s.collapsed}
                  onToggle={s.toggle}
                  panelId={s.panelId}
                  className="border-b px-[14px]"
                  titleClassName="text-[15px] font-medium"
                  meta={
                    <>
                      <span className="text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                        <span className="pg-num">{sec.components.filter((c) => c.status === "up").length}</span> of{" "}
                        <span className="pg-num">{sec.components.length}</span> up
                      </span>
                      {sec.uptime_pct != null && <UptimeValue value={sec.uptime_pct} precision={precision} className="hidden sm:inline" />}
                    </>
                  }
                />
                <ul id={s.panelId} hidden={s.collapsed} aria-label={`${sec.name} components`}>
                  {sec.components.map((c) => {
                    const st = uiState(c.status);
                    return (
                      <li key={c.monitor_id} className="ps-row border-b" style={{ borderColor: "var(--p-line)" }}>
                        <span className="ps-area-glyph">
                          <StatusGlyph state={st} />
                        </span>
                        <span className="ps-area-name truncate text-[13.5px]">{c.name}</span>
                        <span className="ps-area-pct">
                          <UptimeValue value={c.uptime_90d} precision={precision} />
                        </span>
                        <span className="ps-area-bars">
                          <UptimeBars bars={c.daily_bars} label={c.name} height={14} {...barProps} />
                        </span>
                        <span className="ps-area-state">
                          <StateWord state={st} className="text-[13px]" />
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </section>
      )}

      <section aria-labelledby={`${uid}-history`}>
        {panelHeading(`${uid}-history`, "Past incidents, last 30 days")}
        {data.recent_incidents.length === 0 ? (
          <p className="pg-panel-subtle px-4 py-3 text-[13.5px]" style={{ color: "var(--p-muted)" }}>
            No incidents in the last 30 days.
          </p>
        ) : (
          <ol className="pg-panel">
            {buildDayLog(data.recent_incidents, 30, 0, nowMs).flatMap((e) =>
              e.kind === "day" && e.incidents.length > 0
                ? [
                    <li key={e.day} className="grid gap-x-4 gap-y-0.5 border-b px-4 py-2.5 last:border-b-0 sm:grid-cols-[5.5rem_minmax(0,1fr)]" style={{ borderColor: "var(--p-line)" }}>
                      <time dateTime={e.day} className="pg-num pt-px text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                        {dayShort(e.day)}
                      </time>
                      <div className="space-y-2.5">{pastDay(e.incidents)}</div>
                    </li>,
                  ]
                : [],
            )}
          </ol>
        )}
      </section>

      {(!data.preview || showFeeds) && (
        <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
          {!data.preview && (
            <section id={`${uid}-subscribe`} aria-labelledby={`${uid}-subscribe-title`} className="pg-panel space-y-4 p-5">
              {subscribeIntro("text-[15px] font-medium")}
              {subscribeForm}
            </section>
          )}
          {showFeeds && (
            <section aria-labelledby={`${uid}-badge-title`} className="pg-panel p-5">
              {badgeBlock("text-[15px] font-medium")}
            </section>
          )}
        </div>
      )}
    </div>
  );

  /* =====================================================================
   * Newspaper (flat)
   * ===================================================================== */
  const renderPaper = () => {
    const log = buildDayLog(data.recent_incidents, 30, 7, nowMs);
    const counts2: Array<{ state: UiState; label: string; n: number }> = [
      { state: "up", label: "Working", n: summary.up },
      { state: "down", label: "Down", n: data.components.filter((c) => c.status === "down").length },
      { state: "degraded", label: "Degraded", n: data.components.filter((c) => c.status === "degraded").length },
      { state: "maintenance", label: "Maintenance", n: data.components.filter((c) => c.status === "maintenance").length },
      { state: "paused", label: "Paused", n: summary.paused },
    ];
    const uptimes = data.components.map((c) => c.uptime_90d).filter((v): v is number => v != null);
    const avg = uptimes.length ? uptimes.reduce((a, b) => a + b, 0) / uptimes.length : null;
    return (
      <div className={`ps-wrap ${width} space-y-12 py-8`}>
        <section aria-label="Current status" className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_17rem]">
          <div className="min-w-0">
            <p className="text-[13px] font-medium">
              <StateWord state={summary.state} label={summary.short} />
            </p>
            <p className="ps-headline mt-4">
              {summary.headline}
            </p>
            <p className="mt-5 max-w-[56ch] text-[17px] leading-relaxed [text-wrap:pretty]">{summary.standfirst}</p>
          </div>
          <aside aria-label="Today in numbers" className="lg:border-l lg:pl-6" style={{ borderColor: "var(--p-line)" }}>
            <p className="pg-label">Today in numbers</p>
            <dl className="text-[13.5px]">
              {counts2
                .filter((c) => c.n > 0 || c.state === "up" || c.state === "down")
                .map((c) => (
                  <div key={c.label} className="flex items-center justify-between border-b py-2" style={{ borderColor: "var(--p-line)" }}>
                    <dt>
                      <StateWord state={c.state} label={c.label} />
                    </dt>
                    <dd className="pg-num">{c.n}</dd>
                  </div>
                ))}
              <div className="flex items-center justify-between border-b py-2" style={{ borderColor: "var(--p-line)" }}>
                <dt>Open incidents</dt>
                <dd className="pg-num">{data.active_incidents.length}</dd>
              </div>
              <div className="flex items-center justify-between py-2">
                <dt>
                  Uptime, <span className="pg-num">{barDays}</span> days
                </dt>
                <dd className="pg-num">{avg != null ? `${avg.toFixed(precision)}%` : "No data"}</dd>
              </div>
            </dl>
          </aside>
        </section>

        {data.active_incidents.length > 0 && (
          <section aria-labelledby={`${uid}-active`} className="border-t pt-6" style={{ borderColor: "var(--p-line-strong)" }}>
            <h2 id={`${uid}-active`} className="sr-only">
              Open incidents
            </h2>
            <div className="grid gap-x-10 gap-y-8 md:grid-cols-2">
              {data.active_incidents.map((inc) => (
                <article key={inc.id} aria-labelledby={`${uid}-inc-${inc.id}`} className="min-w-0">
                  <p className="flex flex-wrap items-center gap-x-3 text-[13px]">
                    {sevWord(inc)}
                    <span style={{ color: "var(--p-muted)" }}>{capitalize(inc.status)}</span>
                  </p>
                  <h3 id={`${uid}-inc-${inc.id}`} className="mt-2 text-[20px] font-medium leading-tight tracking-[-0.02em] [text-wrap:balance]">
                    {inc.title}
                  </h3>
                  <p className="mt-1 text-[13px]" style={{ color: "var(--p-muted)" }}>
                    <Clock iso={inc.started_at} prefix="Started " relative />
                  </p>
                  <ol className="mt-4 border-t" style={{ borderColor: "var(--p-line)" }}>
                    <li className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3 border-b py-3 text-[14px]" style={{ borderColor: "var(--p-line)" }}>
                      <span className="text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                        Latest
                      </span>
                      <div className="min-w-0">
                        <p className="font-medium">{capitalize(inc.status)}</p>
                        {inc.cause && <Cause text={inc.cause} className="leading-relaxed" />}
                      </div>
                    </li>
                    <li className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3 border-b py-3 text-[14px]" style={{ borderColor: "var(--p-line)" }}>
                      <span className="pg-num text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                        {formatClockUtc(inc.started_at).replace(" UTC", "")}
                      </span>
                      <p>Incident opened.</p>
                    </li>
                  </ol>
                </article>
              ))}
            </div>
          </section>
        )}

        {maintenances.length > 0 && (
          <section aria-labelledby={`${uid}-maint`} className="border-t" style={{ borderColor: "var(--p-line-strong)" }}>
            <h2 id={`${uid}-maint`} className="sr-only">
              Maintenance
            </h2>
            <ul>
              {maintenances.map(({ mw, state }) => (
                <li key={mw.id} className="grid gap-x-8 gap-y-1 border-b py-4 md:grid-cols-[10rem_minmax(0,1fr)_auto]" style={{ borderColor: "var(--p-line)" }}>
                  <span className="text-[13px]">{maintWord(state)}</span>
                  <div className="min-w-0">
                    <h3 className="text-[17px] font-medium">{mw.title}</h3>
                    {mw.description && <Cause text={mw.description} className="mt-1 text-[14px] leading-relaxed" style={{ color: "var(--p-muted)" }} />}
                  </div>
                  <span className="pg-num text-[13px] md:text-right" style={{ color: "var(--p-muted)" }}>
                    {utcWindow(mw.starts_at, mw.ends_at)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby={`${uid}-components`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b pb-3" style={{ borderColor: "var(--p-ink)" }}>
            <h2 id={`${uid}-components`} className="text-[24px] font-medium tracking-[-0.025em]">
              Components
            </h2>
            <p className="text-[13px]" style={{ color: "var(--p-muted)" }}>
              One mark per day, oldest on the left
            </p>
          </div>
          {!hasComponents ? (
            <div className="mt-4">{emptyComponents}</div>
          ) : (
            sections.map((sec, idx) => {
              const s = sectionInfo(sec, idx);
              return (
                <div key={s.key} className="ps-paper-sec border-b py-5" style={{ borderColor: "var(--p-line-strong)" }}>
                  <div className="min-w-0">
                    <SectionHeader
                      sec={sec}
                      state={s.state}
                      collapsed={s.collapsed}
                      onToggle={s.toggle}
                      panelId={s.panelId}
                      className=""
                      level={3}
                      titleClassName="text-[18px] font-medium tracking-[-0.02em]"
                      meta={null}
                    />
                    <p className="mt-1 flex flex-wrap items-center gap-x-3 text-[13px]">
                      <StateWord state={s.state} />
                      {sec.uptime_pct != null && (
                        <span style={{ color: "var(--p-muted)" }}>
                          <span className="pg-num">{sec.uptime_pct.toFixed(precision)}%</span> over <span className="pg-num">{barDays}</span> days
                        </span>
                      )}
                    </p>
                  </div>
                  <ul id={s.panelId} hidden={s.collapsed} aria-label={`${sec.name} components`} className="min-w-0">
                    {sec.components.map((c) => {
                      const st = uiState(c.status);
                      return (
                        <li key={c.monitor_id} className="ps-paper-row border-b last:border-b-0" style={{ borderColor: "var(--p-line)" }}>
                          <span className="ps-area-name truncate text-[14px] font-medium">{c.name}</span>
                          <span className="ps-area-state md:justify-self-start">
                            <StateWord state={st} label={st === "up" ? "Working" : undefined} className="text-[13px]" />
                          </span>
                          <span className="ps-area-pct">
                            <UptimeValue value={c.uptime_90d} precision={precision} />
                          </span>
                          <span className="ps-area-bars">
                            <UptimeBars bars={c.daily_bars} label={c.name} height={16} {...barProps} />
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })
          )}
        </section>

        <section aria-labelledby={`${uid}-history`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b pb-3" style={{ borderColor: "var(--p-ink)" }}>
            <h2 id={`${uid}-history`} className="text-[24px] font-medium tracking-[-0.025em]">
              Incident history
            </h2>
            <p className="text-[13px]" style={{ color: "var(--p-muted)" }}>
              Last 30 days, UTC
            </p>
          </div>
          <ol className="grid md:grid-cols-2 md:gap-x-10">
            {log.map((e) => {
              const d = new Date(e.kind === "day" ? e.day : e.to);
              return (
                <li
                  key={e.kind === "day" ? e.day : e.from}
                  className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-4 border-b py-4"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <div>
                    {e.kind === "day" ? (
                      <>
                        <p className="pg-num text-[22px] leading-none">{String(d.getUTCDate()).padStart(2, "0")}</p>
                        <p className="mt-1 text-[12px]" style={{ color: "var(--p-muted)" }}>
                          {d.toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" })}
                          <br />
                          {d.toLocaleDateString(undefined, { weekday: "long", timeZone: "UTC" })}
                        </p>
                      </>
                    ) : (
                      <p className="pg-num text-[13px]">{quietLabel(e.from, e.to)}</p>
                    )}
                  </div>
                  {e.kind === "quiet" || e.incidents.length === 0 ? (
                    <p className="text-[13.5px]" style={{ color: "var(--p-muted)" }}>
                      No incidents reported.
                    </p>
                  ) : (
                    <div className="space-y-3">{pastDay(e.incidents)}</div>
                  )}
                </li>
              );
            })}
          </ol>
        </section>

        {!data.preview && (
          <section
            id={`${uid}-subscribe`}
            aria-labelledby={`${uid}-subscribe-title`}
            className="grid grid-cols-1 items-start gap-6 border-t pt-8 md:grid-cols-2"
            style={{ borderColor: "var(--p-ink)" }}
          >
            {subscribeIntro("text-[24px] font-medium leading-tight tracking-[-0.025em]")}
            {subscribeForm}
          </section>
        )}
        {showFeeds && (
          <section aria-labelledby={`${uid}-badge-title`} className="border-t pt-6" style={{ borderColor: "var(--p-line)" }}>
            <div className="max-w-[640px]">{badgeBlock("text-[24px] font-medium tracking-[-0.025em]")}</div>
          </section>
        )}
      </div>
    );
  };

  /* =====================================================================
   * Calendar (spark)
   * ===================================================================== */
  const renderCalendar = () => {
    const log = buildDayLog(data.recent_incidents, 30, 7, nowMs).filter(
      (e, i) => e.kind === "day" && (i < 7 || e.incidents.length > 0),
    ) as Array<Extract<LogEntry, { kind: "day" }>>;
    const cardHeading = (id: string, text: string) => (
      <h2 id={id} className="mb-2.5 text-[15px] font-medium">
        {text}
      </h2>
    );
    return (
      <div className={`ps-wrap ${width} space-y-8 py-6`}>
        <section aria-label="Current status" className="pg-panel flex items-start gap-4 p-5 sm:p-6" style={{ boxShadow: "var(--p-shadow)" }}>
          <span
            className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-[var(--r-lg)]"
            style={{ backgroundColor: tone.bg, color: tone.color }}
          >
            <ToneIcon tone={summary.tone} className="h-6 w-6" />
          </span>
          <div className="min-w-0">
            <p className="text-[22px] font-medium leading-tight tracking-[-0.025em] sm:text-[26px]">
              {summary.friendly}
            </p>
            <p className="mt-1.5 text-[14.5px] leading-relaxed [text-wrap:pretty]">
              {summary.sentence === "All systems are working." ? "" : `${summary.sentence} `}
              {summary.detail}
            </p>
            <p className="mt-2 inline-flex items-center gap-1.5 text-[13px]" style={{ color: "var(--p-muted)" }}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                Updated <Clock iso={data.updated_at} />, refreshes every minute
              </span>
            </p>
          </div>
        </section>

        {data.active_incidents.length > 0 && (
          <section aria-labelledby={`${uid}-active`}>
            {cardHeading(`${uid}-active`, "Active incidents")}
            <ul className="space-y-3">
              {data.active_incidents.map((inc) => {
                const t = severityTone(inc.severity);
                return (
                  <li key={inc.id}>
                    <article aria-labelledby={`${uid}-inc-${inc.id}`} className="pg-panel p-5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <h3 id={`${uid}-inc-${inc.id}`} className="text-[14px] font-medium leading-snug">
                          {inc.title}
                        </h3>
                        <span className="pg-badge" data-state={TONE_STATE[t]}>
                          <StatusGlyph state={TONE_STATE[t]} />
                          {severityLabel(inc.severity)}
                        </span>
                      </div>
                      <ol className="ps-steps mt-4" style={{ "--ps-step": TONE_COLOR[t].color } as React.CSSProperties}>
                        <li>
                          <p className="text-[14px] font-medium">{capitalize(inc.status)}</p>
                          {inc.cause && <Cause text={inc.cause} className="mt-0.5 text-[14px] leading-relaxed" />}
                        </li>
                        <li>
                          <p className="text-[14px] font-medium">
                            Started{" "}
                            <span className="font-normal" style={{ color: "var(--p-muted)" }}>
                              <Clock iso={inc.started_at} relative />
                            </span>
                          </p>
                        </li>
                      </ol>
                    </article>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {maintenances.length > 0 && (
          <section aria-labelledby={`${uid}-maint`}>
            {cardHeading(`${uid}-maint`, "Maintenance")}
            <ul className="space-y-3">
              {maintenances.map(({ mw, state }) => (
                <li key={mw.id} className="pg-panel flex items-start gap-4 p-5">
                  <span
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--r-md)]"
                    style={{ backgroundColor: "var(--st-info-bg)", color: "var(--st-info)" }}
                  >
                    <CalendarClock className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-[14px] font-medium">{mw.title}</h3>
                    {mw.description && <Cause text={mw.description} className="mt-0.5 text-[14px] leading-relaxed" style={{ color: "var(--p-muted)" }} />}
                    <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                      {maintWord(state)}
                      <span className="pg-num" style={{ color: "var(--p-muted)" }}>
                        {utcWindow(mw.starts_at, mw.ends_at)}
                      </span>
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby={`${uid}-components`}>
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <h2 id={`${uid}-components`} className="text-[15px] font-medium">
              Components, last <span className="pg-num">{barDays}</span> days
            </h2>
            <ul className="flex flex-wrap gap-x-3 text-[12px]" style={{ color: "var(--p-muted)" }} aria-label="Legend">
              {[
                { c: "var(--st-up)", l: "99.5% or more" },
                { c: "var(--st-warn)", l: "95% to 99.5%" },
                { c: "var(--st-down)", l: "Below 95%" },
                { c: "var(--st-empty)", l: "No data" },
              ].map((x) => (
                <li key={x.l} className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-[2px]" style={{ backgroundColor: x.c }} aria-hidden="true" />
                  {x.l}
                </li>
              ))}
            </ul>
          </div>
          {!hasComponents ? (
            emptyComponents
          ) : (
            <div className="space-y-3">
              {sections.map((sec, idx) => {
                const s = sectionInfo(sec, idx);
                return (
                  <section key={s.key} className="pg-panel" style={{ overflow: "visible" }}>
                    <SectionHeader
                      sec={sec}
                      state={s.state}
                      collapsed={s.collapsed}
                      onToggle={s.toggle}
                      panelId={s.panelId}
                      className={`px-4 py-2 ${s.collapsed ? "" : "border-b"}`}
                      titleClassName="text-[15px] font-medium"
                      meta={
                        <>
                          <StateWord state={s.state} className="hidden text-[13px] sm:inline-flex" />
                          {sec.uptime_pct != null && <UptimeValue value={sec.uptime_pct} precision={precision} />}
                        </>
                      }
                    />
                    <ul id={s.panelId} hidden={s.collapsed} aria-label={`${sec.name} components`}>
                      {sec.components.map((c) => {
                        const st = uiState(c.status);
                        return (
                          <li key={c.monitor_id} className="ps-cal-row border-b last:border-b-0" style={{ borderColor: "var(--p-line)" }}>
                            <div className="ps-area-name">
                              <span className="block truncate text-[14px] font-medium">{c.name}</span>
                              <StateWord state={st} className="text-[12.5px]" />
                            </div>
                            <div className="ps-area-bars">
                              <UptimeBars bars={c.daily_bars} label={c.name} variant="calendar" {...barProps} />
                            </div>
                            <div className="ps-area-pct">
                              <UptimeValue value={c.uptime_90d} precision={precision} />
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
        </section>

        <section aria-labelledby={`${uid}-history`}>
          {cardHeading(`${uid}-history`, "Past incidents")}
          <ol className="pg-panel">
            {log.map((e) => (
              <li key={e.day} className="grid gap-x-4 gap-y-1 border-b px-4 py-3 last:border-b-0 sm:grid-cols-[7rem_minmax(0,1fr)]" style={{ borderColor: "var(--p-line)" }}>
                <span className="text-[13px] font-medium">
                  {new Date(e.day).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}
                </span>
                {e.incidents.length === 0 ? (
                  <span className="text-[13.5px]" style={{ color: "var(--p-muted)" }}>
                    No incidents reported
                  </span>
                ) : (
                  <div className="space-y-3">{pastDay(e.incidents)}</div>
                )}
              </li>
            ))}
          </ol>
        </section>

        {!data.preview && (
          <section id={`${uid}-subscribe`} aria-labelledby={`${uid}-subscribe-title`} className="pg-panel space-y-4 p-5 sm:p-6">
            {subscribeIntro("text-[15px] font-medium")}
            {subscribeForm}
          </section>
        )}
        {showFeeds && (
          <section aria-labelledby={`${uid}-badge-title`} className="pg-panel p-5 sm:p-6">
            {badgeBlock("text-[15px] font-medium")}
          </section>
        )}
      </div>
    );
  };

  const body =
    layout === "signal" ? renderRows() : layout === "flat" ? renderPaper() : layout === "spark" ? renderCalendar() : renderBoard();

  return (
    <div data-theme={themeAttr} className="ps-root" style={accentStyle}>
      {data.custom_css && <style>{data.custom_css}</style>}

      <a className="pg-skip-link" href="#status-main">
        Skip to content
      </a>

      {data.preview && (
        <div
          role="status"
          className="border-b"
          style={{ backgroundColor: "var(--st-warn-bg)", borderColor: "var(--st-warn-line)" }}
        >
          <div className={`ps-wrap ${width} flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-[13.5px]`}>
            <span className="inline-flex items-center gap-2 font-medium" style={{ color: "var(--st-warn)" }}>
              <EyeOff className="h-4 w-4" aria-hidden="true" />
              Preview, not published
            </span>
            <span style={{ color: "var(--p-muted)" }}>
              Only members of this workspace can see it. Visitors get a page-not-found error until you publish it.
            </span>
          </div>
        </div>
      )}

      {header}

      <main id="status-main" className="pg-enter">
        {body}
      </main>

      {footer}
    </div>
  );
}

import {
  Activity,
  Bell,
  Braces,
  CalendarClock,
  ChevronDown,
  CircleCheck,
  CircleX,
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
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useParams } from "react-router-dom";
import { ArrowGlyph, BrandMark } from "../components/BrandMark";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { StatusBadge } from "../components/StatusBadge";
import {
  type DailyUptimeBar,
  type PublicComponentItem,
  type PublicSectionItem,
  type PublicStatusLockedPayload,
  type PublicStatusPayload,
  api,
} from "../lib/api";
import {
  COLOR_THEMES,
  isLightColorTheme,
  resolveDataThemeAttr,
} from "../lib/status-themes";
import { formatDuration, relativeTime } from "../lib/time";

type Layout = "classic" | "signal" | "flat" | "spark";
type Tone = "up" | "warn" | "down" | "info" | "neutral";
type PublicIncident = PublicStatusPayload["active_incidents"][number];
type PublicMaintenance = PublicStatusPayload["maintenances"][number];
type LoadError = "not_found" | "network" | "unauthorized";
type MaintenanceState = "live" | "scheduled" | "completed";

const MAINT_RANK: Record<MaintenanceState, number> = { live: 0, scheduled: 1, completed: 2 };
const MAINT_LABEL: Record<MaintenanceState, string> = {
  live: "In progress",
  scheduled: "Scheduled",
  completed: "Completed",
};

const TONE: Record<Tone, { color: string; bg: string; line: string }> = {
  up: { color: "var(--st-up)", bg: "var(--st-up-bg)", line: "var(--st-up-line)" },
  warn: {
    color: "var(--st-warn)",
    bg: "var(--st-warn-bg)",
    line: "var(--st-warn-line)",
  },
  down: {
    color: "var(--st-down)",
    bg: "var(--st-down-bg)",
    line: "var(--st-down-line)",
  },
  info: {
    color: "var(--st-info)",
    bg: "var(--st-info-bg)",
    line: "var(--st-info-line)",
  },
  neutral: { color: "var(--p-muted)", bg: "var(--p-hover)", line: "var(--p-line)" },
};

const LAYOUT_WIDTH: Record<Layout, string> = {
  classic: "max-w-[920px]",
  signal: "max-w-[980px]",
  flat: "max-w-[800px]",
  spark: "max-w-[1080px]",
};

/* ---------- formatting ---------- */

function formatAbsolute(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** Daily bars are keyed by UTC midnight; format in UTC so the label never slips a day. */
function formatBarDay(day: string): string {
  return new Date(day).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatWindow(start: string, end: string): string {
  const endLabel =
    new Date(start).toDateString() === new Date(end).toDateString()
      ? new Date(end).toLocaleTimeString(undefined, { timeStyle: "short" })
      : formatAbsolute(end);
  return `${formatAbsolute(start)} to ${endLabel}`;
}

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

function Timestamp({ iso, prefix }: { iso: string; prefix?: string }) {
  return (
    <time dateTime={iso} title={formatAbsolute(iso)}>
      {prefix}
      {relativeTime(iso)}
    </time>
  );
}

/* ---------- status mapping ---------- */

function sectionBadgeStatus(status: string): string {
  switch (status) {
    case "major_outage":
      return "down";
    case "degraded_performance":
      return "degraded";
    case "under_maintenance":
      return "maintenance";
    default:
      return "up";
  }
}

function componentTone(status: string): Tone {
  switch (status) {
    case "up":
      return "up";
    case "degraded":
      return "warn";
    case "down":
      return "down";
    case "maintenance":
      return "info";
    default:
      return "neutral";
  }
}

const COMPONENT_LABEL: Record<string, string> = {
  up: "Operational",
  degraded: "Degraded",
  down: "Down",
  maintenance: "Maintenance",
};

function severityTone(severity: string): Tone {
  const s = severity.toLowerCase();
  if (s === "critical" || s === "major") return "down";
  if (s === "minor") return "warn";
  return "info";
}

interface Summary {
  headline: string;
  detail: string;
  tone: Tone;
}

function deriveSummary(data: PublicStatusPayload): Summary {
  const comps = data.components;
  const total = comps.length;
  const names = (status: string) =>
    comps.filter((c) => c.status === status).map((c) => c.name);
  const down = names("down");
  const degraded = names("degraded");
  const maint = names("maintenance");
  const affected = down.length + degraded.length + maint.length;
  const incidents = data.active_incidents.length;

  if (total === 0) {
    return {
      headline: "No components published yet",
      detail: "Live status will appear here once components are added to this page.",
      tone: "neutral",
    };
  }

  let headline = "All systems operational";
  let tone: Tone = "up";
  switch (data.overall_status) {
    case "major_outage":
      headline = down.length * 2 >= total ? "Major outage" : "Partial outage";
      tone = "down";
      break;
    case "degraded_performance":
      headline = "Degraded performance";
      tone = "warn";
      break;
    case "under_maintenance":
      headline = "Under maintenance";
      tone = "info";
      break;
  }

  const parts: string[] = [];
  if (down.length)
    parts.push(`${listNames(down)} ${down.length === 1 ? "is" : "are"} down.`);
  if (degraded.length)
    parts.push(
      `${listNames(degraded)} ${degraded.length === 1 ? "is" : "are"} running slower than usual.`,
    );
  if (maint.length)
    parts.push(
      `${listNames(maint)} ${maint.length === 1 ? "is" : "are"} under maintenance.`,
    );
  // A declared incident while every component checks out (e.g. one posted by the team) must not
  // sit under a green "All systems operational" banner.
  if (tone === "up" && incidents > 0) {
    headline = incidents === 1 ? "Active incident" : "Active incidents";
    tone = "warn";
  }
  if (affected > 0) {
    parts.push(`${affected} of ${total} components affected.`);
  } else if (tone === "up") {
    parts.push(
      total === 1
        ? "The component on this page is running normally."
        : `All ${total} components are running normally.`,
    );
  } else if (incidents > 0) {
    parts.push(
      `We are working on ${plural(incidents, "active incident")}. Automated checks are passing for ${total === 1 ? "the component" : `all ${total} components`} on this page.`,
    );
  } else {
    parts.push(`${total} of ${total} components reporting.`);
  }
  return { headline, detail: parts.join(" "), tone };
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

/** Quiet status text (dot + label) for the Flat layout, where boxed badges would fight the rules. */
function StatusText({ status }: { status: string }) {
  const tone = TONE[componentTone(status)];
  return (
    <span
      className="inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] font-medium"
      style={{ color: tone.color }}
    >
      <span
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: tone.color }}
        aria-hidden="true"
      />
      {COMPONENT_LABEL[status] ?? "No data"}
    </span>
  );
}

/* ---------- uptime bars ---------- */

type DayBucket = "up" | "warn" | "down" | "none";

function dayBucket(b: DailyUptimeBar): DayBucket {
  if (b.total_checks === 0) return "none";
  if (b.uptime_pct >= 99.5) return "up";
  if (b.uptime_pct >= 95) return "warn";
  return "down";
}

const BUCKET_COLOR: Record<DayBucket, string> = {
  up: "var(--st-up)",
  warn: "var(--st-warn)",
  down: "var(--st-down)",
  none: "var(--p-line-strong)",
};

const MIN_BAR_PX = 3;

function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) =>
      setWidth(Math.round(entry.contentRect.width)),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

function UptimeBars({
  bars,
  barStyle,
  barDays,
  precision,
  label,
  size,
  axis = false,
}: {
  bars: DailyUptimeBar[];
  barStyle: string;
  barDays: number;
  precision: number;
  label: string;
  size: "lg" | "sm";
  axis?: boolean;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);

  const style = barStyle === "signal" || barStyle === "blocks" ? barStyle : "bars";
  const gap = style === "signal" ? 0 : style === "blocks" ? 1 : 2;
  // Keep every bar at least MIN_BAR_PX wide: narrow screens show the most recent days only.
  const fit =
    width > 0 ? Math.max(7, Math.floor((width + gap) / (MIN_BAR_PX + gap))) : bars.length;
  const shown = bars.length > fit ? bars.slice(bars.length - fit) : bars;
  const n = shown.length;
  const days = n === bars.length ? Math.min(bars.length, barDays) : n;

  const height =
    style === "signal"
      ? size === "lg"
        ? "h-4"
        : "h-2.5"
      : style === "blocks"
        ? size === "lg"
          ? "h-6"
          : "h-4"
        : size === "lg"
          ? "h-8"
          : "h-5";

  let checks = 0;
  let upChecks = 0;
  let outageDays = 0;
  let degradedDays = 0;
  for (const b of shown) {
    checks += b.total_checks;
    upChecks += b.up_checks;
    const k = dayBucket(b);
    if (k === "down") outageDays += 1;
    else if (k === "warn") degradedDays += 1;
  }
  const rangePct = checks > 0 ? (upChecks / checks) * 100 : null;
  const ariaLabel =
    n === 0
      ? `${label}: no uptime history yet`
      : `${label}, last ${plural(days, "day")}: ${
          rangePct != null ? `${rangePct.toFixed(precision)}% uptime` : "no data"
        }, ${plural(outageDays, "day")} with outages, ${plural(
          degradedDays,
          "day",
        )} degraded. Use the arrow keys to read each day.`;

  const activeBar = active != null && active < n ? shown[active] : null;

  const onMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const idx = Math.floor(((e.clientX - r.left) / r.width) * n);
    setKeyboard(false);
    setActive(Math.min(n - 1, Math.max(0, idx)));
  };

  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (n === 0) return;
    const cur = active ?? n - 1;
    let next: number | null = null;
    if (e.key === "ArrowLeft") next = Math.max(0, cur - 1);
    else if (e.key === "ArrowRight") next = Math.min(n - 1, cur + 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = n - 1;
    else if (e.key === "Escape") {
      setActive(null);
      return;
    }
    if (next != null) {
      e.preventDefault();
      setKeyboard(true);
      setActive(next);
    }
  };

  // Signal ribbon: merge consecutive days with the same status into one segment.
  const runs: Array<{ bucket: DayBucket; len: number }> = [];
  if (style === "signal") {
    for (const b of shown) {
      const k = dayBucket(b);
      const last = runs[runs.length - 1];
      if (last && last.bucket === k) last.len += 1;
      else runs.push({ bucket: k, len: 1 });
    }
  }

  const leftPct = active != null && n > 0 ? ((active + 0.5) / n) * 100 : 0;

  return (
    <div>
      <div ref={ref} className="relative">
        <div
          role="img"
          aria-label={ariaLabel}
          tabIndex={n > 0 ? 0 : undefined}
          onMouseMove={n > 0 ? onMove : undefined}
          onMouseLeave={() => setActive(null)}
          onFocus={() => {
            setKeyboard(true);
            setActive(n - 1);
          }}
          onBlur={() => setActive(null)}
          onKeyDown={onKey}
          className={`relative flex w-full ${height} ${
            style === "signal" ? "gap-px overflow-hidden rounded-[3px]" : ""
          } ${style === "blocks" ? "gap-px" : ""} ${style === "bars" ? "gap-[2px]" : ""}`}
          style={{ outlineOffset: 3 }}
        >
          {n === 0 ? (
            <div
              className="h-full w-full rounded-[2px]"
              style={{ backgroundColor: "var(--p-surface-2)" }}
            />
          ) : style === "signal" ? (
            runs.map((r, i) => (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: runs have no identity beyond position
                key={i}
                className="h-full"
                style={{ flexGrow: r.len, flexBasis: 0, backgroundColor: BUCKET_COLOR[r.bucket] }}
              />
            ))
          ) : (
            shown.map((b) => (
              <div
                key={b.day}
                className={`h-full min-w-0 flex-1 ${
                  style === "bars" ? "rounded-[2px]" : ""
                }`}
                style={{ backgroundColor: BUCKET_COLOR[dayBucket(b)] }}
              />
            ))
          )}
          {activeBar && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -inset-y-[3px] rounded-[2px]"
              style={{
                left: `${(active! / n) * 100}%`,
                width: `max(${100 / n}%, 3px)`,
                boxShadow: "0 0 0 1.5px var(--p-ink)",
              }}
            />
          )}
        </div>

        {activeBar && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute bottom-full z-[var(--z-menu)] mb-2 whitespace-nowrap rounded-[var(--r-sm)] border px-3 py-2 text-[13px] leading-snug"
            style={{
              left: `${leftPct}%`,
              transform: `translateX(-${leftPct}%)`,
              backgroundColor: "var(--p-surface)",
              borderColor: "var(--p-line-strong)",
              color: "var(--p-ink)",
              boxShadow:
                "0 12px 28px -14px color-mix(in srgb, var(--p-bg) 50%, rgb(0 0 0 / 0.8))",
            }}
          >
            <div className="font-medium">{formatBarDay(activeBar.day)}</div>
            {activeBar.total_checks === 0 ? (
              <div style={{ color: "var(--p-muted)" }}>No data for this day</div>
            ) : (
              <div className="flex items-center gap-2">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: BUCKET_COLOR[dayBucket(activeBar)] }}
                />
                <span className="font-mono tabular-nums">
                  {activeBar.uptime_pct.toFixed(precision)}%
                </span>
                <span style={{ color: "var(--p-muted)" }}>
                  uptime, {activeBar.total_checks.toLocaleString()} checks
                </span>
              </div>
            )}
          </div>
        )}
        <span className="sr-only" aria-live="polite">
          {keyboard && activeBar
            ? `${formatBarDay(activeBar.day)}: ${
                activeBar.total_checks === 0
                  ? "no data"
                  : `${activeBar.uptime_pct.toFixed(precision)}% uptime`
              }`
            : ""}
        </span>
      </div>

      {axis && n > 0 && (
        <div
          className="mt-1.5 flex justify-between font-mono text-[12px]"
          style={{ color: "var(--p-muted)" }}
          aria-hidden="true"
        >
          <span>{plural(days, "day")} ago</span>
          <span>Today</span>
        </div>
      )}
    </div>
  );
}

/* ---------- sections ---------- */

/**
 * Section heading row. Collapsible sections use a real button (aria-expanded + aria-controls);
 * its hit area stretches over the whole row while the rollup meta stays outside the heading name.
 */
function SectionHeader({
  sec,
  collapsed,
  onToggle,
  panelId,
  titleClassName,
  className,
  meta,
}: {
  sec: PublicSectionItem;
  collapsed: boolean;
  onToggle: () => void;
  panelId: string;
  titleClassName: string;
  className: string;
  meta: ReactNode;
}) {
  return (
    <div className={`relative flex flex-wrap items-center gap-x-3 gap-y-2 ${className}`}>
      <h2 className={`min-w-[10rem] flex-1 ${titleClassName}`}>
        {sec.collapsible ? (
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-controls={panelId}
            onClick={onToggle}
            className="inline-flex min-h-[32px] max-w-full items-center gap-2 text-left after:absolute after:inset-0 after:content-['']"
            style={{ color: "inherit", font: "inherit", letterSpacing: "inherit" }}
          >
            <ChevronDown
              aria-hidden="true"
              className="h-4 w-4 shrink-0 transition-transform"
              style={{
                color: "var(--p-muted)",
                transform: collapsed ? "rotate(-90deg)" : undefined,
              }}
            />
            <span className="truncate">{sec.name}</span>
          </button>
        ) : (
          <span className="block truncate">{sec.name}</span>
        )}
      </h2>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1">{meta}</div>
    </div>
  );
}

function UptimeValue({
  value,
  precision,
  suffix = "",
  className = "text-[13px]",
}: {
  value: number | null;
  precision: number;
  suffix?: string;
  className?: string;
}) {
  return (
    <span
      className={`font-mono tabular-nums ${className}`}
      style={{ color: "var(--p-muted)" }}
    >
      {value != null ? (
        <>
          {value.toFixed(precision)}%
          {suffix && <span className="hidden sm:inline">{suffix}</span>}
        </>
      ) : (
        "No data yet"
      )}
    </span>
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
  const [data, setData] = useState<PublicStatusPayload | null>(
    initialData ?? null,
  );
  const [locked, setLocked] = useState<PublicStatusLockedPayload | null>(
    initialLocked ?? null,
  );
  const [err, setErr] = useState<LoadError | null>(null);
  const [retrying, setRetrying] = useState(false);

  // Unlock gate state
  const [unlockPassword, setUnlockPassword] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [unlockErr, setUnlockErr] = useState<string | null>(null);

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
    typeof window !== "undefined"
      ? window.matchMedia("(prefers-color-scheme: light)").matches
      : false,
  );

  // Collapsed section map (sectionKey -> boolean)
  const [collapsedSections, setCollapsedSections] = useState<
    Record<string, boolean>
  >({});

  // Re-render once a minute so relative times ("3m ago") stay honest.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setTick((v) => v + 1), 60_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const listener = (e: MediaQueryListEvent) =>
      setSystemPrefersLight(e.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);

  /** `silent` refreshes keep the current view on failure instead of showing an error screen. */
  const fetchBySlug = useCallback(async (slug: string, silent = false) => {
    if (!silent) setErr(null);
    try {
      const res = await fetch(`/api/v1/public/status/${slug}`, {
        credentials: "include",
      });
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
  const dataThemeAttr = resolveDataThemeAttr(
    effectiveTheme,
    systemPrefersLight,
  );
  const currentlyLight = isLightColorTheme(
    dataThemeAttr ??
      (effectiveTheme === "system" && systemPrefersLight ? "light" : "forest"),
  );
  // Forest lives on :root; still mark the wrapper so portalled menus inherit accent overrides.
  const themeAttr = dataThemeAttr ?? "forest";

  // Document title, description, theme color and favicon for this page. The server injects the
  // same tags into index.html for crawlers; this keeps them right in the SPA and restores the
  // app defaults when the visitor navigates away.
  const metaTitle = data?.title ?? locked?.title;
  const metaDescription =
    (data ? data.description : locked?.description) ??
    (metaTitle ? `Live status, uptime history and incidents for ${metaTitle}.` : "");
  const metaFavicon = data?.favicon_url ?? null;
  const metaThemeColor =
    COLOR_THEMES.find((c) => c.id === themeAttr)?.bg ?? COLOR_THEMES[0].bg;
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
      setThemeOverride(
        !isLightColorTheme(baseTheme) && baseTheme !== "system"
          ? baseTheme
          : "forest",
      );
    } else {
      setThemeOverride(isLightColorTheme(baseTheme) ? baseTheme : "light");
    }
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSlug) return;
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
        setUnlockErr(
          body?.error ? capitalize(String(body.error)) : "That password is not correct.",
        );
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
          ? {
              subscriber_type: "webhook",
              webhook_url: target,
              webhook_secret: webhookSecret.trim() || undefined,
            }
          : {
              subscriber_type: "email",
              email: target,
            };
      const res = await api<{ subscribed?: boolean; verification_required?: boolean }>(
        `/api/v1/public/status/${activeSlug}/subscribe`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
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
        e instanceof Error
          ? `${capitalize(e.message.replace(/\.$/, ""))}.`
          : "Could not subscribe. Try again.",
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

  const jumpToSubscribe = () => {
    const section = document.getElementById(`${uid}-subscribe`);
    if (!section) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    section.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
    const field =
      document.getElementById(subMode === "webhook" ? "sub-webhook-url" : "sub-email") ??
      document.getElementById(`${uid}-subscribe-title`);
    field?.focus({ preventScroll: true });
  };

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
      <div
        className="flex min-h-[100dvh] items-center justify-center px-5 py-12"
        style={{ backgroundColor: "var(--p-bg)", color: "var(--p-ink)" }}
      >
        <main className="pg-panel w-full max-w-[460px] p-7">
          <span className="pg-empty__icon" aria-hidden="true">
            {err === "network" ? (
              <RefreshCw className="h-5 w-5" />
            ) : err === "unauthorized" ? (
              <Lock className="h-5 w-5" />
            ) : (
              <SearchX className="h-5 w-5" />
            )}
          </span>
          <h1 className="mt-4 text-[22px] leading-tight tracking-[-0.02em]">{c.title}</h1>
          <p className="mt-2 text-[15px] leading-relaxed" style={{ color: "var(--p-muted)" }}>
            {c.body}
          </p>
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
      </div>
    );
  }

  /* ---------- password gate ---------- */
  if (locked && !data) {
    const gateStyle: React.CSSProperties = locked.accent_color
      ? ({
          backgroundColor: "var(--p-bg)",
          color: "var(--p-ink)",
          "--p-accent": locked.accent_color,
          "--p-action": locked.accent_color,
        } as React.CSSProperties)
      : { backgroundColor: "var(--p-bg)", color: "var(--p-ink)" };

    return (
      <div
        data-theme={themeAttr}
        className="flex min-h-[100dvh] flex-col items-center justify-center gap-6 px-5 py-12"
        style={gateStyle}
      >
        <main className="pg-panel w-full max-w-[440px] p-7">
          <div className="flex items-center gap-3">
            {locked.logo_url ? (
              <img
                src={locked.logo_url}
                alt={`${locked.title} logo`}
                className="h-8 w-8 rounded-[4px] object-contain"
              />
            ) : (
              <BrandMark size={28} />
            )}
            <div className="min-w-0">
              <h1 className="text-[20px] leading-tight tracking-[-0.02em]">
                {locked.title}
              </h1>
              <p
                className="mt-0.5 inline-flex items-center gap-1.5 text-[13px]"
                style={{ color: "var(--p-muted)" }}
              >
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                Protected status page
              </p>
            </div>
          </div>

          <p className="mt-5 text-[15px] leading-relaxed" style={{ color: "var(--p-muted)" }}>
            {locked.description
              ? locked.description
              : `Enter the access password to see live status and incident history for ${locked.title}.`}
          </p>

          <form onSubmit={handleUnlock} noValidate className="mt-6 space-y-4">
            <div>
              <label htmlFor="sp-unlock-pw" className="pg-label">
                Access password
              </label>
              <input
                id="sp-unlock-pw"
                type="password"
                autoComplete="current-password"
                autoFocus
                value={unlockPassword}
                onChange={(e) => {
                  setUnlockPassword(e.target.value);
                  if (unlockErr) setUnlockErr(null);
                }}
                aria-invalid={unlockErr ? true : undefined}
                aria-describedby={unlockErr ? "sp-unlock-err" : undefined}
                className="pg-input"
                style={unlockErr ? { borderColor: "var(--st-down)" } : undefined}
              />
              {unlockErr && (
                <p
                  id="sp-unlock-err"
                  role="alert"
                  className="mt-1.5 text-[13px]"
                  style={{ color: "var(--st-down)" }}
                >
                  {unlockErr}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={unlocking}
              className="pg-btn pg-btn--primary w-full"
            >
              <Lock className="h-4 w-4" aria-hidden="true" />
              <span>{unlocking ? "Checking password" : "Unlock status page"}</span>
            </button>
          </form>
        </main>
        {(locked.footer_text || !locked.hide_powered_by) && (
          <footer
            className="flex flex-col items-center gap-2 text-center text-[13px]"
            style={{ color: "var(--p-muted)" }}
          >
            {locked.footer_text && <p>{locked.footer_text}</p>}
            {!locked.hide_powered_by && (
              <p className="inline-flex items-center gap-2">
                <BrandMark size={16} />
                Powered by Uptime
              </p>
            )}
          </footer>
        )}
      </div>
    );
  }

  /* ---------- loading ---------- */
  if (!data) {
    return (
      <div
        className="min-h-[100dvh]"
        style={{ backgroundColor: "var(--p-bg)", color: "var(--p-ink)" }}
      >
        <div role="status" aria-live="polite" className="sr-only">
          Loading status page
        </div>
        <div aria-hidden="true">
          <div className="border-b" style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-surface)" }}>
            <div className="mx-auto flex max-w-[920px] flex-wrap items-center justify-between gap-4 px-5 py-6 sm:px-8">
              <div className="flex items-center gap-3">
                <div className="pg-skeleton h-8 w-8" />
                <div className="space-y-2">
                  <div className="pg-skeleton h-5 w-52" />
                  <div className="pg-skeleton h-3.5 w-72 max-w-[60vw]" />
                </div>
              </div>
              <div className="flex gap-2">
                <div className="pg-skeleton h-11 w-40" />
                <div className="pg-skeleton h-11 w-11" />
              </div>
            </div>
          </div>
          <div className="mx-auto max-w-[920px] space-y-8 px-5 py-8 sm:px-8 sm:py-10">
            <div className="pg-panel flex items-center gap-4 p-6">
              <div className="pg-skeleton h-10 w-10" />
              <div className="flex-1 space-y-2.5">
                <div className="pg-skeleton h-6 w-56" />
                <div className="pg-skeleton h-4 w-full max-w-[420px]" />
              </div>
            </div>
            {[4, 3].map((rows, s) => (
              <div key={s} className="pg-panel">
                <div className="border-b px-5 py-4" style={{ borderColor: "var(--p-line)" }}>
                  <div className="pg-skeleton h-5 w-40" />
                </div>
                {Array.from({ length: rows }).map((_, r) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: static placeholder rows
                  <div key={r} className="space-y-3 px-5 py-4">
                    <div className="flex justify-between">
                      <div className="pg-skeleton h-4 w-36" />
                      <div className="pg-skeleton h-4 w-24" />
                    </div>
                    <div className="pg-skeleton h-8 w-full" />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  /* ---------- loaded ---------- */
  const precision = Math.max(0, Math.min(6, data.uptime_precision ?? 2));
  const layout: Layout = (
    ["classic", "signal", "flat", "spark"].includes(data.layout_theme)
      ? data.layout_theme
      : "classic"
  ) as Layout;
  const barStyle = data.bar_style || "bars";
  const barDays = data.bar_days || 90;
  const width = LAYOUT_WIDTH[layout];
  const flat = layout === "flat";
  const summary = deriveSummary(data);
  const tone = TONE[summary.tone];
  const operational = summary.tone === "up";

  // Use structured sections from API (falling back to grouping components if needed)
  const sections: PublicSectionItem[] =
    data.sections && data.sections.length > 0
      ? data.sections
      : Object.entries(
          data.components.reduce<Record<string, PublicComponentItem[]>>(
            (acc, comp) => {
              acc[comp.group_name] = acc[comp.group_name] || [];
              acc[comp.group_name].push(comp);
              return acc;
            },
            {},
          ),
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

  const accentStyle: React.CSSProperties = data.accent_color
    ? ({
        backgroundColor: "var(--p-bg)",
        color: "var(--p-ink)",
        "--p-accent": data.accent_color,
        "--p-action": data.accent_color,
      } as React.CSSProperties)
    : { backgroundColor: "var(--p-bg)", color: "var(--p-ink)" };

  const operationalCount = data.components.filter((c) => c.status === "up").length;
  const uptimeValues = data.components
    .map((c) => c.uptime_90d)
    .filter((v): v is number => v != null);
  const avgOverallUptime =
    uptimeValues.length > 0
      ? uptimeValues.reduce((a, b) => a + b, 0) / uptimeValues.length
      : null;

  const barProps = { barStyle, barDays, precision };

  // The API also returns windows that ended in the last 7 days: label them as completed and
  // list in-progress first, then upcoming (soonest first), then completed (latest first).
  const nowMs = Date.now();
  const maintenances = data.maintenances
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
  const liveMaint = maintenances.filter((m) => m.state === "live").length;
  const plannedMaint = maintenances.filter((m) => m.state === "scheduled").length;

  /* ---------- header ---------- */
  const headerChrome: Record<Layout, { wrap: string; pad: string; title: string }> = {
    classic: { wrap: "border-b", pad: "py-6", title: "text-[24px] sm:text-[26px]" },
    signal: { wrap: "border-b", pad: "py-3.5", title: "text-[19px]" },
    flat: { wrap: "", pad: "pt-10 pb-2", title: "text-[28px] sm:text-[32px]" },
    spark: { wrap: "border-b", pad: "py-5", title: "text-[22px] sm:text-[24px]" },
  };
  const hc = headerChrome[layout];

  const feedItems = [
    { label: "RSS feed", icon: Rss, href: `/status/${data.slug}/rss.xml` },
    { label: "JSON summary", icon: Braces, href: `/status/${data.slug}/summary.json` },
    { label: "Status badge (SVG)", icon: Image, href: `/status/${data.slug}/badge.svg` },
  ];

  const header = (
    <header
      className={hc.wrap}
      style={{
        backgroundColor: flat ? "transparent" : "var(--p-surface)",
        borderColor: "var(--p-line)",
      }}
    >
      <div
        className={`mx-auto flex ${width} flex-col gap-4 px-5 sm:px-8 ${hc.pad} ${
          flat ? "" : "sm:flex-row sm:items-center sm:justify-between"
        }`}
      >
        <div className="flex min-w-0 items-start gap-3">
          {data.logo_url ? (
            <img
              src={data.logo_url}
              alt={`${data.title} logo`}
              className={`${layout === "signal" ? "h-7 w-7" : "h-9 w-9"} shrink-0 rounded-[4px] object-contain`}
            />
          ) : (
            <span className={layout === "signal" ? "mt-0.5" : "mt-1"}>
              <BrandMark size={layout === "signal" ? 24 : 30} />
            </span>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className={`${hc.title} leading-[1.12] tracking-[-0.03em] [text-wrap:balance]`}>
                {data.title}
              </h1>
              {data.password_protected && (
                <span className="pg-chip">
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  Private
                </span>
              )}
            </div>
            {data.description && (
              <p
                className={`mt-1 max-w-[62ch] [text-wrap:pretty] ${
                  layout === "signal" ? "text-[14px]" : "text-[15px]"
                }`}
                style={{ color: "var(--p-muted)" }}
              >
                {data.description}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {!data.preview && (
            <button
              type="button"
              onClick={jumpToSubscribe}
              className="pg-btn pg-btn--primary min-w-0 flex-1 sm:flex-none"
            >
              <Bell className="h-4 w-4" aria-hidden="true" />
              <span>
                Subscribe<span className="hidden md:inline"> to updates</span>
              </span>
            </button>
          )}
          {!data.password_protected && !data.preview && (
            <Menu
              label="Feeds"
              items={feedItems}
              align="end"
              minWidth={230}
              triggerClassName="pg-btn pg-btn--secondary"
            >
              <Rss className="h-4 w-4" aria-hidden="true" />
              <span className="max-[379px]:sr-only">Feeds</span>
              <ChevronDown className="h-3.5 w-3.5 max-[379px]:hidden" aria-hidden="true" style={{ color: "var(--p-muted)" }} />
            </Menu>
          )}
          <button
            type="button"
            onClick={toggleLightDark}
            aria-label="Dark mode"
            aria-pressed={!currentlyLight}
            title={currentlyLight ? "Switch to dark mode" : "Switch to light mode"}
            className="pg-icon-btn h-11 w-11 shrink-0 border"
            style={{ borderColor: "var(--p-line-strong)", color: "var(--p-ink)" }}
          >
            {currentlyLight ? (
              <Moon className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Sun className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </header>
  );

  /* ---------- status summary ---------- */
  const updated = (
    <p className="font-mono text-[13px] tabular-nums" style={{ color: "var(--p-muted)" }}>
      <Timestamp iso={data.updated_at} prefix="Updated " />
    </p>
  );

  const summaryTitleId = `${uid}-summary`;
  const summaryCopy = (big: string) => (
    <div className="min-w-0 flex-1">
      <h2 id={summaryTitleId} className={`${big} font-medium leading-tight tracking-[-0.02em]`}>
        {summary.headline}
      </h2>
      <p className="mt-1.5 max-w-[68ch] text-[15px] leading-relaxed [text-wrap:pretty]">
        {summary.detail}
      </p>
    </div>
  );
  const iconTile = (sizeCls: string, iconCls: string) => (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-[var(--r-md)] ${sizeCls}`}
      style={{ backgroundColor: tone.bg, color: tone.color }}
    >
      <ToneIcon tone={summary.tone} className={iconCls} />
    </span>
  );

  let summaryBlock: ReactNode;
  if (layout === "flat") {
    summaryBlock = (
      <section
        aria-labelledby={summaryTitleId}
        className="border-b pb-8"
        style={{ borderColor: "var(--p-line-strong)" }}
      >
        <div className="flex items-start gap-4">
          <span className="mt-1.5" style={{ color: tone.color }}>
            <ToneIcon tone={summary.tone} className="h-7 w-7" />
          </span>
          {summaryCopy("text-[26px] sm:text-[30px]")}
        </div>
        <div className="mt-3 sm:pl-11">{updated}</div>
      </section>
    );
  } else if (layout === "signal") {
    summaryBlock = (
      <section
        aria-labelledby={summaryTitleId}
        className="rounded-[var(--r-md)] border"
        style={{
          borderColor: operational ? "var(--p-line)" : tone.line,
          backgroundColor: "var(--p-surface)",
        }}
      >
        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:gap-4 sm:p-5">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            {iconTile("h-9 w-9", "h-[18px] w-[18px]")}
            {summaryCopy("text-[19px]")}
          </div>
          <div className="sm:pt-1">{updated}</div>
        </div>
        {sections.length > 1 && (
          <ul
            aria-label="Status by section"
            className="flex flex-wrap gap-x-5 gap-y-2 border-t px-4 py-3 sm:px-5"
            style={{ borderColor: "var(--p-line)" }}
          >
            {sections.map((sec) => {
              const st = sectionBadgeStatus(sec.overall_status);
              const t = TONE[componentTone(st)];
              return (
                <li key={sec.id ?? sec.name} className="inline-flex items-center gap-2 text-[14px]">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: t.color }}
                    aria-hidden="true"
                  />
                  <span>{sec.name}</span>
                  <span style={{ color: "var(--p-muted)" }}>{COMPONENT_LABEL[st]}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    );
  } else {
    summaryBlock = (
      <section
        aria-labelledby={summaryTitleId}
        className="flex flex-col gap-4 rounded-[var(--r-lg)] border p-5 sm:flex-row sm:items-start sm:p-6"
        style={{
          borderColor: operational ? "var(--p-line)" : tone.line,
          backgroundColor: operational
            ? "var(--p-surface)"
            : `color-mix(in srgb, ${tone.color} 7%, var(--p-surface))`,
        }}
      >
        <div className="flex min-w-0 flex-1 items-start gap-4">
          {iconTile("h-11 w-11", "h-5 w-5")}
          {summaryCopy("text-[22px] sm:text-[24px]")}
        </div>
        <div className="sm:pt-1.5">{updated}</div>
      </section>
    );
  }

  /* ---------- spark KPI strip ---------- */
  const kpis =
    layout === "spark" ? (
      <section aria-label="Availability overview">
        <dl
          className="pg-panel grid grid-cols-2 md:grid-cols-4"
          style={{ overflow: "hidden" }}
        >
          {[
            {
              label: "Components up",
              value: `${operationalCount} of ${data.components.length}`,
              color: "var(--p-ink)",
            },
            {
              label: `${barDays}-day uptime`,
              value:
                avgOverallUptime != null ? `${avgOverallUptime.toFixed(precision)}%` : "No data",
              color: "var(--p-ink)",
            },
            {
              label: "Active incidents",
              value: String(data.active_incidents.length),
              color: data.active_incidents.length > 0 ? "var(--st-down)" : "var(--p-ink)",
            },
            {
              label: "Maintenance",
              value:
                liveMaint > 0
                  ? `${liveMaint} in progress`
                  : plannedMaint > 0
                    ? `${plannedMaint} planned`
                    : "None",
              color: liveMaint + plannedMaint > 0 ? "var(--st-info)" : "var(--p-ink)",
            },
          ].map((k, i) => (
            <div
              key={k.label}
              className={`px-5 py-4 ${i % 2 === 1 ? "border-l" : ""} ${i >= 2 ? "border-t md:border-t-0" : ""} ${
                i === 2 ? "md:border-l" : ""
              }`}
              style={{ borderColor: "var(--p-line)" }}
            >
              <dt className="text-[13px]" style={{ color: "var(--p-muted)" }}>
                {k.label}
              </dt>
              <dd
                className="mt-1 font-mono text-[24px] font-medium leading-tight tabular-nums"
                style={{ color: k.color }}
              >
                {k.value}
              </dd>
            </div>
          ))}
        </dl>
      </section>
    ) : null;

  /* ---------- incidents + maintenance ---------- */
  const listShell = flat ? "divide-y border-y" : "pg-panel divide-y overflow-hidden";
  const rowPad = flat ? "py-5" : "p-5";
  const blockHeading = (id: string, text: string, count?: number, icon?: ReactNode) => (
    <div className="mb-3 flex items-center gap-2">
      {icon}
      <h2 id={id} className="text-[18px] font-medium tracking-[-0.01em]">
        {text}
      </h2>
      {count != null && (
        <span className="pg-chip tabular-nums" aria-label={`${count} total`}>
          {count}
        </span>
      )}
    </div>
  );

  const renderIncident = (inc: PublicIncident) => {
    const sev = TONE[severityTone(inc.severity)];
    return (
      <li key={inc.id} className={rowPad} style={{ borderColor: "var(--p-line)" }}>
        <article aria-labelledby={`${uid}-inc-${inc.id}`}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span
              className="inline-flex items-center rounded-[4px] border px-2 py-0.5 text-[13px] font-medium"
              style={{ color: sev.color, backgroundColor: sev.bg, borderColor: sev.line }}
            >
              {capitalize(inc.severity)}
            </span>
            <span className="text-[14px] font-medium">{capitalize(inc.status)}</span>
            <span className="text-[13px]" style={{ color: "var(--p-muted)" }}>
              <Timestamp iso={inc.started_at} prefix="Started " />
            </span>
          </div>
          <h3 id={`${uid}-inc-${inc.id}`} className="mt-2.5 text-[16px] font-medium leading-snug">
            {inc.title}
          </h3>
          {inc.cause && (
            <p className="mt-1.5 max-w-[68ch] text-[15px] leading-relaxed [text-wrap:pretty]">
              <span style={{ color: "var(--p-muted)" }}>Latest update: </span>
              {inc.cause}
            </p>
          )}
        </article>
      </li>
    );
  };

  const renderMaintenance = ({ mw, state }: { mw: PublicMaintenance; state: MaintenanceState }) => {
    const done = state === "completed";
    return (
      <li key={mw.id} className={rowPad} style={{ borderColor: "var(--p-line)" }}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span
            className="inline-flex items-center rounded-[4px] border px-2 py-0.5 text-[13px] font-medium"
            style={
              done
                ? {
                    color: "var(--p-muted)",
                    backgroundColor: "var(--p-hover)",
                    borderColor: "var(--p-line)",
                  }
                : {
                    color: "var(--st-info)",
                    backgroundColor: "var(--st-info-bg)",
                    borderColor: "var(--st-info-line)",
                  }
            }
          >
            {MAINT_LABEL[state]}
          </span>
          <span className="font-mono text-[13px]" style={{ color: "var(--p-muted)" }}>
            {formatWindow(mw.starts_at, mw.ends_at)}
          </span>
        </div>
        <h3 className="mt-2.5 text-[16px] font-medium leading-snug">{mw.title}</h3>
        {mw.description && (
          <p className="mt-1.5 max-w-[68ch] text-[15px] leading-relaxed" style={{ color: "var(--p-muted)" }}>
            {mw.description}
          </p>
        )}
      </li>
    );
  };

  const activeBlock = (
    <>
      {data.active_incidents.length > 0 && (
        <section aria-labelledby={`${uid}-active`}>
          {blockHeading(`${uid}-active`, "Active incidents", data.active_incidents.length)}
          <ul className={listShell} style={{ borderColor: "var(--p-line)" }}>
            {data.active_incidents.map(renderIncident)}
          </ul>
        </section>
      )}
      {data.maintenances.length > 0 && (
        <section aria-labelledby={`${uid}-maint`}>
          {blockHeading(
            `${uid}-maint`,
            "Maintenance",
            undefined,
            <CalendarClock className="h-4 w-4" aria-hidden="true" style={{ color: "var(--st-info)" }} />,
          )}
          <ul className={listShell} style={{ borderColor: "var(--p-line)" }}>
            {maintenances.map(renderMaintenance)}
          </ul>
        </section>
      )}
    </>
  );

  /* ---------- sections per layout ---------- */
  const renderSections = (): ReactNode => {
    if (sections.length === 0 || data.components.length === 0) {
      return (
        <div className={flat ? "border-y" : "pg-panel"} style={{ borderColor: "var(--p-line)" }}>
          <EmptyState icon={Activity} title="No components published yet">
            This page does not list any services yet. Live status and uptime history will
            appear here once the team adds them.
          </EmptyState>
        </div>
      );
    }

    return sections.map((sec, idx) => {
      const key = sec.id ?? sec.name;
      const collapsed = sec.collapsible && !!collapsedSections[key];
      const panelId = `${uid}-section-${idx}`;
      const secStatus = sectionBadgeStatus(sec.overall_status);
      const upCount = sec.components.filter((c) => c.status === "up").length;
      const header = (className: string, titleClassName: string, meta: ReactNode) => (
        <SectionHeader
          sec={sec}
          collapsed={collapsed}
          onToggle={() => toggleSection(key)}
          panelId={panelId}
          className={className}
          titleClassName={titleClassName}
          meta={meta}
        />
      );

      if (layout === "signal") {
        return (
          <section
            key={key}
            className="overflow-hidden rounded-[var(--r-md)] border"
            style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-surface)" }}
          >
            {header(
              "px-4 py-2.5",
              "text-[15px] font-medium",
              <>
                <span className="hidden text-[13px] sm:inline" style={{ color: "var(--p-muted)" }}>
                  {upCount} of {sec.components.length} up
                </span>
                {sec.uptime_pct != null && (
                  <UptimeValue value={sec.uptime_pct} precision={precision} className="hidden text-[13px] sm:inline" />
                )}
                <StatusBadge status={secStatus} />
              </>,
            )}
            <ul
              id={panelId}
              hidden={collapsed}
              aria-label={`${sec.name} components`}
              className="divide-y border-t"
              style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-bg)" }}
            >
              {sec.components.map((c) => (
                <li
                  key={c.monitor_id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_5.5rem_7.5rem] sm:py-2.5 sm:pl-10"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <h3 className="truncate text-[14px] font-medium">{c.name}</h3>
                  <div className="col-span-2 row-start-2 sm:col-span-1 sm:col-start-2 sm:row-start-1">
                    <UptimeBars bars={c.daily_bars} label={c.name} size="sm" {...barProps} />
                  </div>
                  <span className="hidden text-right sm:block">
                    <UptimeValue value={c.uptime_90d} precision={precision} />
                  </span>
                  <span className="flex items-center justify-end gap-3 sm:col-start-4 sm:row-start-1">
                    <span className="sm:hidden">
                      <UptimeValue value={c.uptime_90d} precision={precision} />
                    </span>
                    <StatusBadge status={c.status} />
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      }

      if (layout === "flat") {
        return (
          <section key={key}>
            {header(
              "border-b border-[color:var(--p-line-strong)] pb-2.5",
              "text-[19px] font-medium tracking-[-0.015em]",
              <>
                {sec.uptime_pct != null && (
                  <UptimeValue value={sec.uptime_pct} precision={precision} suffix=" uptime" />
                )}
                <StatusText status={secStatus} />
              </>,
            )}
            <ul id={panelId} hidden={collapsed} className="divide-y" style={{ borderColor: "var(--p-line)" }}>
              {sec.components.map((c) => (
                <li key={c.monitor_id} className="space-y-2.5 py-4" style={{ borderColor: "var(--p-line)" }}>
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <h3 className="text-[15px] font-medium">{c.name}</h3>
                    <div className="flex items-center gap-4">
                      <UptimeValue value={c.uptime_90d} precision={precision} />
                      <StatusText status={c.status} />
                    </div>
                  </div>
                  <UptimeBars bars={c.daily_bars} label={c.name} size="sm" axis {...barProps} />
                </li>
              ))}
            </ul>
          </section>
        );
      }

      if (layout === "spark") {
        return (
          <section key={key}>
            {header(
              "mb-3",
              "text-[17px] font-medium",
              <>
                {sec.uptime_pct != null && (
                  <UptimeValue value={sec.uptime_pct} precision={precision} />
                )}
                <StatusBadge status={secStatus} />
              </>,
            )}
            <ul id={panelId} hidden={collapsed} className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {sec.components.map((c) => (
                <li key={c.monitor_id} className="pg-panel flex flex-col gap-3 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="truncate text-[15px] font-medium">{c.name}</h3>
                    <StatusBadge status={c.status} />
                  </div>
                  <UptimeBars
                    bars={c.daily_bars}
                    label={c.name}
                    size="sm"
                    {...barProps}
                  />
                  <div
                    className="flex items-baseline justify-between text-[13px]"
                    style={{ color: "var(--p-muted)" }}
                  >
                    <span>{barDays}-day uptime</span>
                    <span className="font-mono tabular-nums" style={{ color: "var(--p-ink)" }}>
                      {c.uptime_90d != null ? `${c.uptime_90d.toFixed(precision)}%` : "No data yet"}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      }

      // Classic: editorial card per category
      return (
        <section key={key} className="pg-panel">
          {header(
            `px-5 py-4 ${collapsed ? "" : "border-b border-[color:var(--p-line)]"}`,
            "text-[17px] font-medium",
            <>
              <span className="hidden text-[13px] sm:inline" style={{ color: "var(--p-muted)" }}>
                {upCount} of {sec.components.length} operational
              </span>
              <StatusBadge status={secStatus} />
            </>,
          )}
          <ul id={panelId} hidden={collapsed} className="divide-y" style={{ borderColor: "var(--p-line)" }}>
            {sec.components.map((c) => (
              <li key={c.monitor_id} className="space-y-3 px-5 py-5" style={{ borderColor: "var(--p-line)" }}>
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                  <h3 className="text-[16px] font-medium">{c.name}</h3>
                  <div className="flex items-center gap-3">
                    <UptimeValue value={c.uptime_90d} precision={precision} suffix=" uptime" />
                    <StatusBadge status={c.status} />
                  </div>
                </div>
                <UptimeBars bars={c.daily_bars} label={c.name} size="lg" axis {...barProps} />
              </li>
            ))}
          </ul>
        </section>
      );
    });
  };

  /* ---------- incident history ---------- */
  const history = (
    <section aria-labelledby={`${uid}-history`}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`${uid}-history`} className="text-[18px] font-medium tracking-[-0.01em]">
          Past incidents
        </h2>
        <span className="text-[13px]" style={{ color: "var(--p-muted)" }}>
          Last 30 days
        </span>
      </div>
      {data.recent_incidents.length === 0 ? (
        <p
          className={`${flat ? "border-y py-5" : "pg-panel-subtle px-5 py-4"} text-[15px]`}
          style={{ borderColor: "var(--p-line)", color: "var(--p-muted)" }}
        >
          No incidents in the last 30 days.
        </p>
      ) : (
        <ol className={listShell} style={{ borderColor: "var(--p-line)" }}>
          {data.recent_incidents.map((inc) => (
            <li
              key={inc.id}
              className={`grid gap-x-6 gap-y-1 sm:grid-cols-[9rem_minmax(0,1fr)] ${rowPad}`}
              style={{ borderColor: "var(--p-line)" }}
            >
              <time
                dateTime={inc.started_at}
                title={formatAbsolute(inc.started_at)}
                className="font-mono text-[13px] tabular-nums sm:pt-0.5"
                style={{ color: "var(--p-muted)" }}
              >
                {new Date(inc.started_at).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                })}
              </time>
              <div className="min-w-0">
                <h3 className="text-[15px] font-medium leading-snug">{inc.title}</h3>
                {inc.cause && (
                  <p className="mt-1 max-w-[68ch] text-[14px] leading-relaxed" style={{ color: "var(--p-muted)" }}>
                    {inc.cause}
                  </p>
                )}
                <p className="mt-1.5 text-[13px]" style={{ color: "var(--st-up)" }}>
                  {inc.resolved_at
                    ? `Resolved after ${formatDuration(
                        new Date(inc.resolved_at).getTime() - new Date(inc.started_at).getTime(),
                      )}`
                    : "Resolved"}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );

  /* ---------- subscribe ---------- */
  const fieldErrId = `${uid}-sub-err`;
  const subscribe = (
    <section
      id={`${uid}-subscribe`}
      aria-labelledby={`${uid}-subscribe-title`}
      className={`grid gap-6 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] ${
        flat ? "border-t pt-8" : "pg-panel p-5 sm:p-7"
      }`}
      style={{ borderColor: "var(--p-line-strong)" }}
    >
      <div>
        <h2
          id={`${uid}-subscribe-title`}
          tabIndex={-1}
          className="text-[19px] font-medium tracking-[-0.015em]"
        >
          Subscribe to updates
        </h2>
        <p className="mt-1.5 max-w-[46ch] text-[15px] leading-relaxed" style={{ color: "var(--p-muted)" }}>
          Get a message when an incident on {data.title} opens, changes or is resolved.
          Webhooks receive signed JSON.
        </p>
      </div>

      <div className="min-w-0 space-y-4">
        <div className="pg-segmented" role="group" aria-label="Delivery method">
          <button
            type="button"
            className="pg-segmented__item"
            aria-pressed={subMode === "email"}
            onClick={() => chooseMode("email")}
          >
            <Mail className="h-4 w-4" aria-hidden="true" />
            Email
          </button>
          <button
            type="button"
            className="pg-segmented__item"
            aria-pressed={subMode === "webhook"}
            onClick={() => chooseMode("webhook")}
          >
            <Webhook className="h-4 w-4" aria-hidden="true" />
            Webhook
          </button>
        </div>

        {subscribedTo ? (
          <div
            role="status"
            className="rounded-[var(--r-md)] border px-4 py-3.5 text-[15px] leading-relaxed"
            style={{ borderColor: "var(--st-up-line)", backgroundColor: "var(--st-up-bg)" }}
          >
            <p className="flex items-start gap-2">
              <CircleCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" style={{ color: "var(--st-up)" }} />
              <span>
                {confirmPending
                  ? `Check your inbox. We sent a confirmation link to ${subscribedTo}; updates start once you confirm.`
                  : subMode === "webhook"
                    ? `You're subscribed. Incident events will be posted to ${subscribedTo}.`
                    : `You're subscribed. We'll email ${subscribedTo} about new and updated incidents.`}
              </span>
            </p>
            <button
              type="button"
              className="pg-link mt-2 ml-6"
              onClick={() => setSubscribedTo(null)}
            >
              {subMode === "webhook" ? "Add another webhook" : "Subscribe another address"}
            </button>
          </div>
        ) : subMode === "email" ? (
          <form onSubmit={handleSubscribe} noValidate className="space-y-3">
            <div>
              <label htmlFor="sub-email" className="pg-label">
                Email address
              </label>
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
                className="pg-input"
                style={subErr ? { borderColor: "var(--st-down)" } : undefined}
              />
              {subErr && (
                <p id={fieldErrId} role="alert" className="mt-1.5 text-[13px]" style={{ color: "var(--st-down)" }}>
                  {subErr}
                </p>
              )}
            </div>
            <button type="submit" disabled={submitting} className="pg-btn pg-btn--primary w-full sm:w-auto">
              <span>{submitting ? "Subscribing" : "Subscribe by email"}</span>
              <ArrowGlyph />
            </button>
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
                className="pg-input font-mono text-[14px]"
                style={subErr ? { borderColor: "var(--st-down)" } : undefined}
              />
              {subErr && (
                <p id={fieldErrId} role="alert" className="mt-1.5 text-[13px]" style={{ color: "var(--st-down)" }}>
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
                className="pg-input font-mono text-[14px]"
              />
              <p id={`${uid}-secret-hint`} className="mt-1.5 text-[13px]" style={{ color: "var(--p-muted)" }}>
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
    </section>
  );

  /* ---------- footer ---------- */
  const footer =
    data.footer_text || !data.hide_powered_by ? (
      <footer
        className={`mx-auto ${width} px-5 pb-10 sm:px-8`}
      >
        <div
          className="flex flex-col gap-3 border-t pt-6 text-[13px] sm:flex-row sm:items-center sm:justify-between"
          style={{ borderColor: "var(--p-line)", color: "var(--p-muted)" }}
        >
          {data.footer_text ? <p>{data.footer_text}</p> : <span />}
          {!data.hide_powered_by && (
            <p className="inline-flex items-center gap-2">
              <BrandMark size={16} />
              Powered by Uptime
            </p>
          )}
        </div>
      </footer>
    ) : null;

  const sectionsBlock = (
    <div className={layout === "signal" ? "space-y-3" : layout === "flat" ? "space-y-10" : "space-y-6"}>
      {renderSections()}
    </div>
  );

  return (
    <div data-theme={themeAttr} className="min-h-[100dvh]" style={accentStyle}>
      {data.custom_css && <style>{data.custom_css}</style>}

      <a className="pg-skip-link" href="#status-main">
        Skip to content
      </a>

      {data.preview && (
        <div
          role="status"
          className="border-b"
          style={{
            backgroundColor: "var(--st-warn-bg)",
            borderColor: "var(--st-warn-line)",
            color: "var(--p-ink)",
          }}
        >
          <div
            className={`mx-auto flex ${width} flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 text-[14px] sm:px-8`}
          >
            <span className="inline-flex items-center gap-2 font-medium" style={{ color: "var(--st-warn)" }}>
              <EyeOff className="h-4 w-4" aria-hidden="true" />
              Preview, not published
            </span>
            <span style={{ color: "var(--p-muted)" }}>
              Only members of this workspace can see it. Visitors get a page-not-found error
              until you publish it.
            </span>
          </div>
        </div>
      )}

      {header}

      <main
        id="status-main"
        className={`pg-enter mx-auto ${width} px-5 sm:px-8 ${
          flat ? "space-y-10 py-8" : layout === "signal" ? "space-y-6 py-6 sm:py-8" : "space-y-8 py-8 sm:py-10"
        }`}
      >
        {summaryBlock}
        {kpis}
        {activeBlock}
        {sectionsBlock}
        {history}
        {!data.preview && subscribe}
      </main>

      {footer}
    </div>
  );
}

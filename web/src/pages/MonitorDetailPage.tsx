import {
  ArrowLeft,
  Gamepad2,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCw,
  SearchX,
  Trash2,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  type TooltipProps,
  XAxis,
  YAxis,
} from "recharts";
import { CopyButton } from "../components/CopyButton";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { PageHeader } from "../components/PageHeader";
import {
  StatusBadge,
  StatusGlyph,
  StatusText,
  type UiState,
  stateLabel,
  uiState,
} from "../components/StatusBadge";
import {
  type HistorySlot,
  type MonitorDetail,
  type MonitorItem,
  type RegionPercentileRow,
  type WorkerItem,
  api,
} from "../lib/api";
import { formatCount, formatDateTime, formatMs, formatPct, stripMinecraftFormatting } from "../lib/format";
import { useMonitorData } from "../lib/monitor-data";
import { getMonitorTypeMeta } from "../lib/monitor-types";
import { formatDuration, relativeTime } from "../lib/time";
import "../styles/monitor.css";

type Json = Record<string, unknown>;
type Check = MonitorDetail["recent_checks"][number];
type RegionState = MonitorDetail["regions"][number];
type ChartMode = "recent" | "percentiles" | "phases";

const CHART_TABS = [
  ["recent", "Recent checks"],
  ["percentiles", "Percentiles"],
  ["phases", "Phases"],
] as const;

const GAME_TYPES = ["minecraft_java", "minecraft_bedrock", "source_a2s", "fivem"];
const HTTP_TYPES = ["http", "http_keyword", "http_json"];
const BUCKET_MS = 15 * 60_000;
const TRIGGER_COOLDOWN_MS = 10_000;

/** `check_results.status` smallint, as stored by the server (`CheckStatus::as_smallint`). */
const CHECK_STATE: Record<number, UiState> = {
  0: "down",
  1: "up",
  2: "degraded",
  3: "pending",
  4: "maintenance",
};

const PHASES = [
  ["dns", "DNS", "var(--mon-ph-dns)"],
  ["tcp", "TCP", "var(--mon-ph-tcp)"],
  ["tls", "TLS", "var(--mon-ph-tls)"],
  ["ttfb", "First byte", "var(--mon-ph-ttfb)"],
] as const;

const hhmm = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dayLabel = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dayLabelUtc = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const stamp = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
const numOr = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const round1 = (v: number | null | undefined) => (v != null ? Math.round(v * 10) / 10 : null);
const plural = (n: number, one: string, many = `${one}s`) => `${formatCount(n)} ${n === 1 ? one : many}`;
const capitalize = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** The first sentence of a raw error, capitalized, for one-line display; the full text goes in a title. */
function firstSentence(text: string): string {
  const t = text.trim();
  const stop = t.search(/\.\s/);
  let s = stop > 0 ? t.slice(0, stop) : t.replace(/\.$/, "");
  if (s.length > 60) {
    const colon = s.indexOf(": ", 15);
    if (colon > 0) s = s.slice(0, colon);
  }
  return capitalize(s);
}

/** "every 60s", "every 5m", "every 24h". */
function every(secs: number): string {
  if (secs % 86400 === 0) return `${secs / 86400 === 1 ? "24h" : `${secs / 86400}d`}`;
  if (secs % 3600 === 0) return `${secs / 3600}h`;
  if (secs >= 120 && secs % 60 === 0) return `${secs / 60}m`;
  return `${secs}s`;
}

/** Number and unit for a KPI cell; ms below 10 s, seconds above. */
function msParts(v: number | null | undefined): [string, string] {
  if (v == null) return ["n/a", ""];
  if (v >= 10_000) return [(v / 1000).toFixed(1), "s"];
  return [formatCount(v), "ms"];
}

/** Time of day in UTC, with the date when it is not today: "04:25:47" or "Dec 3, 21:38:25". */
function utcStamp(iso: string): string {
  const d = new Date(iso);
  const time = d.toISOString().slice(11, 19);
  const today = new Date().toISOString().slice(0, 10) === d.toISOString().slice(0, 10);
  return today ? time : `${dayLabelUtc.format(d)}, ${time}`;
}


function uptimeTone(v: number | null | undefined): string | undefined {
  if (v == null) return undefined;
  if (v < 95) return "var(--st-down)";
  if (v < 99) return "var(--st-warn)";
  return undefined;
}

function dayState(b: { total_checks: number; uptime_pct: number }): UiState | undefined {
  if (b.total_checks === 0) return undefined;
  if (b.uptime_pct >= 99.9) return "up";
  if (b.uptime_pct >= 99) return "degraded";
  return "down";
}

/** What the monitor points at, for the header: method and URL, host and port, record and name. */
function targetOf(m: MonitorItem, heartbeatUrl: string | null): { verb?: string; text: string } | null {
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

/** Inserts an empty row wherever consecutive points are further apart than `maxGap`, so lines break. */
function withGaps<T extends { ts: number }>(rows: T[], maxGap: number, empty: (ts: number) => T): T[] {
  const out: T[] = [];
  rows.forEach((r, i) => {
    const prev = rows[i - 1];
    if (prev && r.ts - prev.ts > maxGap) out.push(empty(prev.ts + Math.min(maxGap, (r.ts - prev.ts) / 2)));
    out.push(r);
  });
  return out;
}

const axisProps = {
  stroke: "var(--p-line-strong)",
  tick: { fill: "var(--p-muted)", fontSize: 11.5, fontFamily: "var(--font-mono)" },
  tickLine: false,
} as const;

/**
 * Time axis with explicit, evenly spaced ticks. Recharts' own time-scale ticks repeat values
 * on narrow screens (React duplicate-key errors at 390px). When the range spans more than
 * a day, the first tick and each tick on a new day show the date instead of the time, so
 * "14:00" never appears twice without context.
 */
function timeAxis(first: number, last: number) {
  const ticks =
    last > first ? Array.from({ length: 5 }, (_, i) => Math.round(first + ((last - first) * i) / 4)) : [first];
  const multiDay = last - first > 24 * 3600_000;
  const tickFormatter = (v: number) => {
    if (!multiDay) return hhmm.format(v);
    const i = ticks.indexOf(v);
    const newDay = i <= 0 || new Date(ticks[i - 1]).getDate() !== new Date(v).getDate();
    return newDay ? dayLabel.format(v) : hhmm.format(v);
  };
  return {
    ...axisProps,
    dataKey: "ts",
    type: "number",
    scale: "time",
    domain: [first, last] as [number, number],
    allowDataOverflow: true,
    ticks,
    tickFormatter,
    minTickGap: 24,
    padding: { left: 6, right: 6 },
    tickMargin: 8,
  } as const;
}

const yAxisProps = {
  ...axisProps,
  axisLine: false,
  width: 44,
  domain: [0, "auto"] as [number, string],
  allowDecimals: false,
  tickFormatter: (v: number) => formatCount(v),
} as const;

export function MonitorDetailPage({ liveTick }: { liveTick: number }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const shared = useMonitorData();
  const [detail, setDetail] = useState<MonitorDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [workers, setWorkers] = useState<WorkerItem[]>([]);
  const [chartMode, setChartMode] = useState<ChartMode>("recent");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionMsg, setActionMsg] = useState<{ text: string; failed?: boolean } | null>(null);
  const [coolingDown, setCoolingDown] = useState(false);
  const cooldownTimer = useRef<number | undefined>(undefined);

  const load = () => {
    if (!id) return;
    api<MonitorDetail>(`/api/v1/monitors/${id}?limit=80`)
      .then((d) => {
        setDetail(d);
        setLoadError(null);
      })
      .catch((err: unknown) =>
        setLoadError(err instanceof Error ? err.message : "Could not load this monitor"),
      );
  };

  useEffect(load, [id, liveTick]);

  useEffect(() => {
    api<WorkerItem[]>("/api/v1/workers")
      .then(setWorkers)
      .catch(() => setWorkers([]));
  }, []);

  useEffect(() => () => window.clearTimeout(cooldownTimer.current), []);

  // A previous monitor's data never shows under a new id.
  const current = detail && detail.monitor.id === id ? detail : null;

  if (!current) {
    if (loadError) {
      const notFound = /404|not found/i.test(loadError);
      return (
        <div className="pg-enter space-y-6">
          <PageHeader eyebrow={<BackLink />} title={notFound ? "Monitor not found" : "Monitor"} />
          <section className="pg-panel" role="alert">
            {notFound ? (
              <EmptyState
                icon={SearchX}
                title="This monitor does not exist"
                action={
                  <Link to="/monitors" className="pg-btn pg-btn--secondary">
                    Back to monitors
                  </Link>
                }
              >
                It may have been deleted, or it belongs to another workspace.
              </EmptyState>
            ) : (
              <EmptyState
                icon={RotateCw}
                title="We could not load this monitor"
                action={
                  <button type="button" onClick={load} className="pg-btn pg-btn--secondary">
                    <RotateCw className="h-4 w-4" />
                    <span>Try again</span>
                  </button>
                }
              >
                {capitalize(loadError)}. Check that the server is reachable.
              </EmptyState>
            )}
          </section>
        </div>
      );
    }
    return <DetailSkeleton />;
  }

  const d = current;
  const m = d.monitor;
  const c = m.config as Json;
  const meta = getMonitorTypeMeta(m.monitor_type);
  const state = uiState(m.status, m.paused);
  const isHeartbeat = m.monitor_type === "heartbeat";
  const isGame = GAME_TYPES.includes(m.monitor_type);
  const group = shared.groups.find((g) => g.id === m.group_id);
  const listed = shared.monitors?.find((x) => x.id === m.id);
  const statusPages = listed?.status_page_count ?? m.status_page_count;
  const target = targetOf(m, d.heartbeat_url);

  // The freshest non-empty result metadata across regions.
  const latestMeta: Json =
    [...d.regions]
      .filter((r) => Object.keys(r.last_metadata ?? {}).length > 0)
      .sort((a, b) => b.last_checked_at.localeCompare(a.last_checked_at))[0]?.last_metadata ??
    d.recent_checks.find((ch) => Object.keys(ch.metadata ?? {}).length > 0)?.metadata ??
    {};

  const badgeLabel =
    state === "paused" || state === "pending"
      ? stateLabel(state)
      : `${stateLabel(state)} for ${formatDuration(Date.now() - new Date(m.status_since).getTime())}`;

  const startCooldown = () => {
    setCoolingDown(true);
    window.clearTimeout(cooldownTimer.current);
    cooldownTimer.current = window.setTimeout(() => setCoolingDown(false), TRIGGER_COOLDOWN_MS);
  };

  const handleTogglePause = async () => {
    try {
      await api(`/api/v1/monitors/${m.id}`, {
        method: "PATCH",
        body: JSON.stringify({ paused: !m.paused }),
      });
      setActionMsg({ text: m.paused ? "Monitoring resumed." : "Monitoring paused." });
      load();
      shared.reload();
    } catch (err) {
      setActionMsg({
        text: err instanceof Error ? capitalize(err.message) : "Could not update the monitor.",
        failed: true,
      });
    }
  };

  const handleTrigger = async () => {
    try {
      await api(`/api/v1/monitors/${m.id}/trigger`, { method: "POST" });
      setActionMsg({ text: "Check queued. Results appear below within a few seconds." });
      startCooldown();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      // 429: a check was requested less than 10 s ago. 409: paused, or no probe runs it.
      if (/just requested|try again|429/i.test(msg)) startCooldown();
      setActionMsg({ text: msg ? `${capitalize(msg)}.` : "Could not queue the check.", failed: true });
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await api(`/api/v1/monitors/${m.id}`, { method: "DELETE" });
      shared.reload();
      navigate("/monitors");
    } catch (err) {
      setActionMsg({
        text: err instanceof Error ? capitalize(err.message) : "Could not delete the monitor.",
        failed: true,
      });
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  const checks24h = d.region_percentiles.reduce((sum, r) => sum + r.checks_24h, 0);
  const checkedRegions = d.region_percentiles.filter((r) => r.checks_24h > 0).length;

  return (
    <div className="pg-enter mon-scope @container space-y-4">
      {/* Header: name and state, target and context, actions */}
      <header className="flex flex-col gap-3 @3xl:flex-row @3xl:items-start @3xl:justify-between">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <h1 className="pg-page-title min-w-0 break-words">{m.name}</h1>
            <StatusBadge status={m.status} paused={m.paused} label={badgeLabel} />
          </div>
          <div className="mon-meta">
            {target && (
              <span className="flex min-w-0 max-w-full items-center gap-1">
                <code className="mon-target" title={target.text}>
                  {target.verb && <span className="mon-target__verb">{target.verb}</span>}
                  <span className="mon-target__text">{target.text}</span>
                </code>
                {isHeartbeat && <CopyButton value={target.text} label="Copy push URL" />}
              </span>
            )}
            <span>{meta.label}</span>
            {group && <span>{group.name}</span>}
            {m.last_checked_at && (
              <span title={formatDateTime(m.last_checked_at)}>
                {isHeartbeat ? "Last push" : "Checked"} {relativeTime(m.last_checked_at)}
              </span>
            )}
            {m.tags.length > 0 && (
              <span className="flex flex-wrap gap-1">
                {m.tags.map((t) => (
                  <span key={t} className="pg-chip">
                    {t}
                  </span>
                ))}
              </span>
            )}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {!isHeartbeat && !m.paused && (
            <button
              type="button"
              onClick={handleTrigger}
              disabled={coolingDown}
              title={coolingDown ? "A check was just queued. You can run another in a few seconds." : undefined}
              className="pg-btn pg-btn--primary"
            >
              <RefreshCw className={`h-4 w-4 ${coolingDown ? "animate-spin [animation-duration:2s]" : ""}`} />
              <span>{coolingDown ? "Check queued" : "Check now"}</span>
            </button>
          )}
          <button type="button" onClick={handleTogglePause} className="pg-btn pg-btn--secondary">
            {m.paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
            <span>{m.paused ? "Resume" : "Pause"}</span>
          </button>
          <Link to={`/monitors/${m.id}/edit`} aria-label="Edit monitor" className="pg-btn pg-btn--secondary">
            <Pencil className="h-4 w-4" />
            <span>Edit</span>
          </Link>
          <Menu
            label={`More actions for ${m.name}`}
            triggerLabel="More actions"
            triggerClassName="pg-icon-btn border-[var(--p-line-strong)]"
            align="end"
            items={[
              {
                label: "Delete monitor",
                icon: Trash2,
                danger: true,
                onSelect: () => setConfirmDelete(true),
              },
            ]}
          >
            <MoreHorizontal className="h-4 w-4" />
          </Menu>
        </div>
      </header>

      <div role="status" aria-live="polite" className="empty:hidden">
        {actionMsg && (
          <div className="pg-panel-subtle flex items-center justify-between gap-3 py-1 pl-4 pr-1.5 text-[13.5px]">
            <span className="flex items-center gap-2" style={actionMsg.failed ? { color: "var(--st-down)" } : undefined}>
              {actionMsg.failed && <StatusGlyph state="down" />}
              {actionMsg.text}
            </span>
            <button
              type="button"
              onClick={() => setActionMsg(null)}
              aria-label="Dismiss message"
              className="pg-icon-btn"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      <StateBanner detail={d} state={state} />

      {isHeartbeat && <HeartbeatPanel monitor={m} url={d.heartbeat_url} />}

      {/* Key figures, last 24 hours */}
      <section aria-label="Key figures" className="pg-panel overflow-hidden">
        <dl className={`mon-kpis ${isHeartbeat ? "mon-kpis--3" : ""}`}>
          <Kpi
            label="Uptime, 24h"
            value={d.uptime_24h != null ? d.uptime_24h.toFixed(2) : "n/a"}
            unit={d.uptime_24h != null ? "%" : ""}
            tone={uptimeTone(d.uptime_24h)}
            meta={d.uptime_24h != null && d.uptime_24h < 99 ? `Under ${d.uptime_24h < 95 ? 95 : 99}%` : undefined}
          />
          <Kpi
            label="Uptime, 30d"
            value={d.uptime_30d != null ? d.uptime_30d.toFixed(2) : "n/a"}
            unit={d.uptime_30d != null ? "%" : ""}
            tone={uptimeTone(d.uptime_30d)}
          />
          {!isHeartbeat && (
            <>
              <Kpi label="p50" parts={msParts(d.p50_latency_24h)} meta={`Average ${formatMs(d.avg_latency_24h)}`} />
              <Kpi label="p90" parts={msParts(d.p90_latency_24h)} meta={`p95 ${formatMs(d.p95_latency_24h)}`} />
              <Kpi label="p99" parts={msParts(d.p99_latency_24h)} />
            </>
          )}
          <Kpi
            label={isHeartbeat ? "Pushes, 24h" : "Checks, 24h"}
            value={formatCount(checks24h)}
            meta={checkedRegions > 0 ? `From ${plural(checkedRegions, "region")}` : undefined}
          />
        </dl>
      </section>

      <div className="mon-grid">
        <div className="min-w-0 space-y-4">
          {!isHeartbeat && (
            <LatencyPanel
              detail={d}
              mode={chartMode}
              setMode={setChartMode}
              history={shared.history.get(m.id)}
              historyStart={shared.historyStart}
            />
          )}
          <DailyPanel detail={d} />
        </div>
        <aside className="mon-side" aria-label="Monitor facts">
          {isGame && Object.keys(latestMeta).length > 0 && <GameCard type={m.monitor_type} meta={latestMeta} />}
          <ResultCard type={m.monitor_type} meta={latestMeta} />
          <CertificateCard monitor={m} meta={latestMeta} />
          <DomainCard monitor={m} meta={latestMeta} />
          <CheckingCard
            monitor={m}
            channels={d.channel_ids.length}
            statusPages={statusPages}
            regionCount={expectedRegions(m, workers).length}
          />
        </aside>
      </div>

      <RegionsPanel detail={d} workers={workers} />

      <ChecksPanel checks={d.recent_checks} heartbeat={isHeartbeat} />

      <Dialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete ${m.name}?`}
        description="Probes stop checking it and its history, regional state and status page entries are removed. This cannot be undone."
      >
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => setConfirmDelete(false)} className="pg-btn pg-btn--secondary">
            Cancel
          </button>
          <button type="button" onClick={handleDelete} disabled={deleting} className="pg-btn pg-btn--danger">
            <Trash2 className="h-4 w-4" />
            <span>{deleting ? "Deleting..." : "Delete monitor"}</span>
          </button>
        </div>
      </Dialog>
    </div>
  );
}

/* ---------------------------------------------------------------- header parts */

function Kpi({
  label,
  value,
  unit,
  parts,
  meta,
  tone,
}: {
  label: string;
  value?: string;
  unit?: string;
  parts?: [string, string];
  meta?: string;
  tone?: string;
}) {
  const [v, u] = parts ?? [value ?? "n/a", unit ?? ""];
  return (
    <div className="pg-kpi">
      <dt className="pg-kpi__label">{label}</dt>
      <dd className="pg-kpi__value" style={tone ? { color: tone } : undefined}>
        {v}
        {u && <span className="pg-unit ml-0.5 text-[13px]">{u}</span>}
      </dd>
      {meta && <dd className="pg-kpi__meta">{meta}</dd>}
    </div>
  );
}

/** Down, degraded or paused: one plain sentence, since when, and the cause with its full text. */
function StateBanner({ detail, state }: { detail: MonitorDetail; state: UiState }) {
  if (state !== "down" && state !== "degraded" && state !== "paused") return null;
  const m = detail.monitor;
  if (state === "paused") {
    return (
      <section className="mon-banner" data-state="paused" aria-label="Monitor paused">
        <span className="pg-state mt-0.5" data-state="paused">
          <StatusGlyph state="paused" />
          Paused
        </span>
        <p className="min-w-0 flex-1" style={{ color: "var(--p-muted)" }}>
          Probes skip this monitor and it raises no alerts until you resume it.
        </p>
      </section>
    );
  }
  const failing = detail.regions.filter((r) => r.status === "down" || r.status === "degraded");
  const errors = [
    ...failing.map((r) => r.last_error),
    ...detail.recent_checks.filter((ch) => ch.status === 0 || ch.status === 2).map((ch) => ch.error),
  ].filter((e): e is string => Boolean(e));
  // The most common error across failing regions.
  const counts = new Map<string, number>();
  for (const e of errors) counts.set(e, (counts.get(e) ?? 0) + 1);
  const cause = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const since = new Date(m.status_since).getTime();
  const short = cause ? firstSentence(cause) : null;
  return (
    <section className="mon-banner" data-state={state} aria-labelledby="state-banner-title">
      <div className="min-w-0 flex-1">
        <p id="state-banner-title" className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="pg-state" data-state={state}>
            <StatusGlyph state={state} />
            {stateLabel(state)} for {formatDuration(Date.now() - since)}
          </span>
          <span style={{ color: "var(--p-muted)" }}>
            since {formatDateTime(m.status_since)}
            {detail.regions.length > 0 && (
              <>
                , {failing.length} of {plural(detail.regions.length, "region")} failing
              </>
            )}
          </span>
        </p>
        {short && (
          <p className="mt-1.5 font-medium" title={cause ?? undefined}>
            {short}
          </p>
        )}
        {cause && short !== capitalize(cause.trim().replace(/\.$/, "")) && (
          <details className="mt-1">
            <summary>Show the full error</summary>
            <pre>{cause}</pre>
          </details>
        )}
      </div>
    </section>
  );
}

function HeartbeatPanel({ monitor: m, url }: { monitor: MonitorItem; url: string | null }) {
  const c = m.config as Json;
  const expected = numOr(c.expected_interval_secs) ?? m.interval_secs;
  const grace = numOr(c.grace_secs) ?? 0;
  const last = m.last_heartbeat_at;
  const due = last ? new Date(last).getTime() + (expected + grace) * 1000 : null;
  const overdue = due != null && due < Date.now();
  const curl = url ? `curl -fsS -m 10 ${url}` : null;
  return (
    <section aria-labelledby="hb-heading" className="pg-panel">
      <div className="pg-panel__head">
        <h2 id="hb-heading" className="pg-section-title">
          Push endpoint
        </h2>
        {str(c.description) && (
          <span className="truncate text-[12.5px]" style={{ color: "var(--p-muted)" }}>
            {String(c.description)}
          </span>
        )}
      </div>
      <div className="grid gap-5 p-4 @3xl:grid-cols-[minmax(0,240px)_minmax(0,1fr)] @3xl:gap-8">
        <div>
          <p className="text-[12.5px]" style={{ color: "var(--p-muted)" }}>
            Last push
          </p>
          <p className="pg-num mt-0.5 text-[26px] font-medium leading-tight tracking-tight">
            {last ? relativeTime(last) : "No push yet"}
          </p>
          <p className="mt-1 text-[13px]" style={{ color: "var(--p-muted)" }}>
            Expected every <span className="pg-num">{every(expected)}</span>
            {grace > 0 && (
              <>
                , <span className="pg-num">{every(grace)}</span> grace
              </>
            )}
            .
          </p>
          {due != null && (
            <p className="mt-1 text-[13px]">
              {overdue ? (
                <span className="pg-state" data-state="down">
                  <StatusGlyph state="down" />
                  Overdue by {formatDuration(Date.now() - due)}
                </span>
              ) : (
                <span style={{ color: "var(--p-muted)" }}>Next push due by {formatDateTime(new Date(due).toISOString())}</span>
              )}
            </p>
          )}
        </div>
        {url && curl ? (
          <div className="min-w-0 space-y-3">
            <p className="text-[13px]" style={{ color: "var(--p-muted)" }}>
              Call the push URL from cron, systemd or CI after every successful run, for example:
            </p>
            <div className="flex min-w-0 items-center gap-2">
              <code
                className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-[var(--r-md)] border px-3 py-2 font-mono text-[12.5px]"
                style={{ backgroundColor: "var(--p-bg)", borderColor: "var(--p-line)" }}
              >
                {curl}
              </code>
              <CopyButton value={curl} label="Copy curl command" />
            </div>
          </div>
        ) : (
          <p className="text-[13px]" style={{ color: "var(--p-muted)" }}>
            The push URL is not available for this monitor.
          </p>
        )}
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- latency chart */

interface ChartRow {
  ts: number;
  [key: string]: number | [number, number] | string | boolean | null | undefined;
}

function LatencyPanel({
  detail: d,
  mode,
  setMode,
  history,
  historyStart,
}: {
  detail: MonitorDetail;
  mode: ChartMode;
  setMode: (m: ChartMode) => void;
  history: Array<HistorySlot | null> | undefined;
  historyStart: string | null;
}) {
  // Recent checks, oldest first, one point each.
  const recent: ChartRow[] = [...d.recent_checks].reverse().map((ch) => ({
    ts: new Date(ch.checked_at).getTime(),
    total: round1(ch.latency_ms),
    failed: ch.status === 0,
    region: ch.region,
  }));

  const buckets = withGaps(
    d.latency_buckets.map<ChartRow>((b) => ({
      ts: new Date(b.bucket).getTime(),
      p50: round1(b.p50_ms),
      p90: round1(b.p90_ms),
      p99: round1(b.p99_ms),
      band: b.p50_ms != null && b.p90_ms != null ? [round1(b.p50_ms) ?? 0, round1(b.p90_ms) ?? 0] : null,
      dns: round1(b.avg_dns_ms),
      tcp: round1(b.avg_tcp_ms),
      tls: round1(b.avg_tls_ms),
      ttfb: round1(b.avg_ttfb_ms),
    })),
    BUCKET_MS * 1.5,
    (ts) => ({ ts, p50: null, p90: null, p99: null, band: null, dns: null, tcp: null, tls: null, ttfb: null }),
  );

  const bFirst = buckets[0]?.ts ?? 0;
  const bLast = (buckets[buckets.length - 1]?.ts ?? 0) + BUCKET_MS;

  // Hours with failed checks, from the shared 24h history, clipped to the chart's range.
  const failing: Array<[number, number]> = [];
  if (history && historyStart) {
    const start = new Date(historyStart).getTime();
    history.forEach((slot, i) => {
      if (!slot || slot.down === 0) return;
      const x1 = Math.max(start + i * 3600_000, bFirst);
      const x2 = Math.min(start + (i + 1) * 3600_000, bLast);
      if (x2 > x1) failing.push([x1, x2]);
    });
  }

  const hasPhases = buckets.some((b) => b.dns != null || b.tcp != null || b.tls != null || b.ttfb != null);
  const failedChecks = recent.filter((r) => r.failed).length;

  const legend: Array<[string, ReactNode]> =
    mode === "recent"
      ? [
          [
            "Check",
            <svg key="s" width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
              <circle cx="4" cy="4" r="3" fill="var(--mon-s-main)" />
            </svg>,
          ],
          ...(failedChecks > 0 ? [["Failed check", <StatusGlyph key="s" state="down" />] as [string, ReactNode]] : []),
        ]
      : mode === "percentiles"
        ? [
            ["p50", <span key="s" className="mon-swatch mon-swatch--line" style={{ background: "var(--mon-s-main)" }} />],
            ["p50 to p90", <span key="s" className="mon-swatch" style={{ background: "var(--mon-s-band)" }} />],
            ["p99", <span key="s" className="mon-swatch mon-swatch--dash" />],
            ...(failing.length > 0 ? [failingLegend()] : []),
          ]
        : hasPhases
          ? [
              ...PHASES.map(
                ([, label, color]) =>
                  [label, <span key="s" className="mon-swatch" style={{ background: color }} />] as [string, ReactNode],
              ),
              ...(failing.length > 0 ? [failingLegend()] : []),
            ]
          : [];

  const failingAreas = failing.map(([x1, x2]) => (
    <ReferenceArea
      key={x1}
      x1={x1}
      x2={x2}
      ifOverflow="hidden"
      fill="var(--st-down)"
      fillOpacity={0.12}
      stroke="none"
    />
  ));

  return (
    <section aria-labelledby="latency-heading" className="pg-panel">
      <div className="pg-panel__head flex-wrap">
        <h2 id="latency-heading" className="pg-section-title">
          Response time
        </h2>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <ul className="mon-legend" aria-label="Legend">
            {legend.map(([label, swatch]) => (
              <li key={label}>
                {swatch}
                {label}
              </li>
            ))}
          </ul>
          <div className="pg-segmented" role="tablist" aria-label="Latency view">
            {CHART_TABS.map(([key, label]) => (
              <button
                key={key}
                id={`latency-tab-${key}`}
                type="button"
                role="tab"
                aria-selected={mode === key}
                aria-controls="latency-panel"
                tabIndex={mode === key ? 0 : -1}
                onClick={() => setMode(key)}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                  e.preventDefault();
                  const idx = CHART_TABS.findIndex(([k]) => k === key);
                  const next =
                    CHART_TABS[(idx + (e.key === "ArrowRight" ? 1 : -1) + CHART_TABS.length) % CHART_TABS.length][0];
                  setMode(next);
                  document.getElementById(`latency-tab-${next}`)?.focus();
                }}
                className="pg-segmented__item"
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div
        id="latency-panel"
        role="tabpanel"
        aria-labelledby={`latency-tab-${mode}`}
        className="h-[220px] px-2 pb-2 pt-3 @3xl:h-[268px] @3xl:px-3"
      >
        {mode === "recent" ? (
          recent.length === 0 ? (
            <ChartEmpty>No checks recorded yet.</ChartEmpty>
          ) : (
            <ResponsiveContainer width="100%" height="100%" debounce={120}>
              <ComposedChart data={recent} margin={{ top: 8, right: 22, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="var(--p-line)" vertical={false} />
                <XAxis {...timeAxis(recent[0].ts, recent[recent.length - 1].ts)} />
                <YAxis {...yAxisProps} />
                <Tooltip content={<ChartTooltip />} cursor={{ stroke: "var(--p-line-strong)" }} />
                {/* One mark per check, no connecting line: checks from different regions interleave. */}
                <Line
                  type="linear"
                  dataKey="total"
                  name="Latency"
                  stroke="transparent"
                  dot={<CheckDot />}
                  activeDot={{ r: 4, fill: "var(--mon-s-main)", stroke: "var(--p-surface)" }}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          )
        ) : d.latency_buckets.length === 0 ? (
          <ChartEmpty>Waiting for the first 15-minute aggregate.</ChartEmpty>
        ) : mode === "percentiles" ? (
          <ResponsiveContainer width="100%" height="100%" debounce={120}>
            <ComposedChart data={buckets} margin={{ top: 8, right: 22, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="var(--p-line)" vertical={false} />
              <XAxis {...timeAxis(bFirst, bLast)} />
              <YAxis {...yAxisProps} />
              {failingAreas}
              <Tooltip content={<ChartTooltip />} cursor={{ stroke: "var(--p-line-strong)" }} />
              <Area
                type="monotone"
                dataKey="band"
                name="p50 to p90"
                stroke="none"
                fill="var(--mon-s-band)"
                fillOpacity={1}
                isAnimationActive={false}
                activeDot={false}
              />
              <Line
                type="monotone"
                dataKey="p99"
                name="p99"
                stroke="var(--mon-s-tail)"
                strokeWidth={1.25}
                strokeDasharray="4 3"
                dot={false}
                isAnimationActive={false}
              />
              <Line
                type="monotone"
                dataKey="p50"
                name="p50"
                stroke="var(--mon-s-main)"
                strokeWidth={1.75}
                dot={false}
                activeDot={{ r: 3, fill: "var(--mon-s-main)", stroke: "var(--p-surface)" }}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        ) : !hasPhases ? (
          <ChartEmpty>No DNS, TCP, TLS or first byte timings in the last 24 hours.</ChartEmpty>
        ) : (
          <ResponsiveContainer width="100%" height="100%" debounce={120}>
            <BarChart data={buckets} margin={{ top: 8, right: 22, left: 0, bottom: 0 }} barCategoryGap={1}>
              <CartesianGrid stroke="var(--p-line)" vertical={false} />
              <XAxis {...timeAxis(bFirst, bLast)} />
              <YAxis {...yAxisProps} />
              {failingAreas}
              <Tooltip content={<ChartTooltip />} cursor={{ fill: "var(--p-hover)" }} />
              {PHASES.map(([key, label, color]) => (
                <Bar key={key} dataKey={key} stackId="phase" name={label} fill={color} isAnimationActive={false} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  );
}

function failingLegend(): [string, ReactNode] {
  return [
    "Failing",
    <span
      key="s"
      className="mon-swatch"
      style={{ background: "color-mix(in srgb, var(--st-down) 30%, transparent)" }}
    />,
  ];
}

/** One mark per check: a dot, or a diamond in the down colour for a failed check. */
function CheckDot(props: { cx?: number; cy?: number; index?: number; payload?: ChartRow }) {
  const { cx, cy, payload, index } = props;
  if (cx == null || cy == null || !payload || payload.total == null) return <g key={`d${index}`} />;
  if (payload.failed) {
    return (
      <path
        key={`d${index}`}
        d={`M${cx} ${cy - 4.5}L${cx + 4.5} ${cy}L${cx} ${cy + 4.5}L${cx - 4.5} ${cy}Z`}
        fill="var(--st-down)"
        stroke="var(--p-surface)"
        strokeWidth={1}
      />
    );
  }
  return <circle key={`d${index}`} cx={cx} cy={cy} r={2.4} fill="var(--mon-s-main)" />;
}

function ChartTooltip({ active, payload, label }: TooltipProps<number | number[], string>) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload as ChartRow | undefined;
  const entries = payload.filter((p) => p.value != null);
  if (entries.length === 0) return null;
  return (
    <div className="mon-tooltip">
      <p className="pg-num" style={{ color: "var(--p-muted)" }}>
        {stamp.format(Number(label))}
        {typeof row?.region === "string" && <> {row.region}</>}
      </p>
      {row?.failed === true && (
        <p className="mt-1">
          <StatusText state="down" label="Failed check" />
        </p>
      )}
      <ul>
        {entries.map((p) => (
          <li key={String(p.dataKey)}>
            <span className="flex items-center gap-1.5" style={{ color: "var(--p-muted)" }}>
              <span
                className="mon-swatch"
                style={{ background: p.dataKey === "band" ? "var(--mon-s-band)" : (p.color ?? p.stroke) }}
              />
              {p.name}
            </span>
            <span className="pg-num">
              {Array.isArray(p.value)
                ? `${formatCount(p.value[0])} to ${formatCount(p.value[1])} ms`
                : formatMs(p.value as number)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChartEmpty({ children }: { children: string }) {
  return (
    <div className="flex h-full items-center justify-center px-4 text-center text-[13.5px]" style={{ color: "var(--p-muted)" }}>
      {children}
    </div>
  );
}

/* ---------------------------------------------------------------- 90 days */

function DailyPanel({ detail: d }: { detail: MonitorDetail }) {
  // One slot per UTC day for the last 90 days; days without checks stay empty.
  const byDay = new Map(d.daily_bars.map((b) => [b.day.slice(0, 10), b]));
  const today = new Date();
  const days = Array.from({ length: 90 }, (_, i) => {
    const t = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (89 - i));
    const key = new Date(t).toISOString().slice(0, 10);
    return { t, key, bar: byDay.get(key) };
  });
  const recorded = days.filter((x) => x.bar && x.bar.total_checks > 0);
  const under = recorded.filter((x) => (x.bar?.uptime_pct ?? 100) < 99).length;
  const total = recorded.reduce((s, x) => s + (x.bar?.total_checks ?? 0), 0);
  const up = recorded.reduce((s, x) => s + (x.bar?.up_checks ?? 0), 0);
  const label = (t: number) => dayLabelUtc.format(t);
  const counts = { up: 0, degraded: 0, down: 0 };
  for (const x of recorded) {
    const s = x.bar ? dayState(x.bar) : undefined;
    if (s === "up" || s === "degraded" || s === "down") counts[s] += 1;
  }

  return (
    <section aria-labelledby="daily-heading" className="pg-panel">
      <div className="pg-panel__head">
        <h2 id="daily-heading" className="pg-section-title">
          Daily uptime, 90 days
        </h2>
        {recorded.length > 0 && (
          <span className="flex items-center gap-3 text-[12.5px]" style={{ color: "var(--p-muted)" }}>
            <span>
              {under === 0 ? "No days" : plural(under, "day")} under 99%
            </span>
            <span className="pg-num" style={{ color: "var(--p-ink)" }}>
              {formatPct(total > 0 ? (up / total) * 100 : null)}
            </span>
          </span>
        )}
      </div>
      <div className="pg-panel__body">
        {recorded.length === 0 ? (
          <p className="text-[13.5px]" style={{ color: "var(--p-muted)" }}>
            Waiting for the first check results.
          </p>
        ) : (
          <>
            <div
              className="mon-days"
              role="img"
              aria-label={`Daily uptime for the last 90 days: ${counts.up} days at 99.9% or more, ${counts.degraded} from 99% to 99.9%, ${counts.down} under 99%, ${90 - recorded.length} without checks`}
            >
              {days.map(({ key, t, bar }) => (
                <span
                  key={key}
                  data-state={bar ? dayState(bar) : undefined}
                  title={
                    bar && bar.total_checks > 0
                      ? `${label(t)}: ${bar.uptime_pct.toFixed(2)}% up, ${plural(bar.total_checks, "check")}, ${formatCount(bar.down_checks)} failed, average ${formatMs(bar.avg_latency_ms)}`
                      : `${label(t)}: no checks`
                  }
                />
              ))}
            </div>
            <div className="pg-num mt-2 flex justify-between text-[11.5px]" style={{ color: "var(--p-muted)" }}>
              <span>{label(days[0].t)}</span>
              <span>{label(days[45].t)}</span>
              <span>Today</span>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- side cards */

function SideCard({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="pg-panel min-w-0" aria-label={title}>
      <div className="pg-panel__head">
        <h2 className="pg-section-title">{title}</h2>
        {aside}
      </div>
      <div className="pg-panel__body">{children}</div>
    </section>
  );
}

function Rows({ rows }: { rows: Array<[string, ReactNode, boolean?] | false | null | undefined | ""> }) {
  return (
    <dl className="mon-dl">
      {rows
        .filter((r): r is [string, ReactNode, boolean?] => Boolean(r))
        .map(([k, v, mono]) => (
          <div key={k} className="contents">
            <dt>{k}</dt>
            <dd className={mono ? "pg-num" : undefined}>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

function BigFigure({ value, unit, tone }: { value: string; unit: string; tone?: string }) {
  return (
    <p className="flex items-baseline gap-2">
      <span className="pg-num text-[30px] font-medium leading-none tracking-tight" style={tone ? { color: tone } : undefined}>
        {value}
      </span>
      <span className="text-[13px]" style={{ color: "var(--p-muted)" }}>
        {unit}
      </span>
    </p>
  );
}

/** "CN=Cloudflare TLS Issuing ECC CA 3" out of a full distinguished name. */
function commonName(dn: string | null): string | null {
  if (!dn) return null;
  const cn = /CN=([^,]+)/.exec(dn);
  return cn ? cn[1].trim() : dn;
}

function expiryState(days: number | null, warn: number): UiState {
  if (days == null) return "pending";
  if (days <= 0) return "down";
  if (days <= warn) return "degraded";
  return "up";
}

const EXPIRY_LABEL: Partial<Record<UiState, string>> = { up: "Valid", degraded: "Expiring", down: "Expired" };

function CertificateCard({ monitor: m, meta }: { monitor: MonitorItem; meta: Json }) {
  const c = m.config as Json;
  const tls = (meta.tls as Json | undefined) ?? (m.monitor_type === "tls" ? meta : undefined);
  const expires = m.ssl_expires_at ?? str(tls?.not_after);
  if (!expires) return null;
  const days =
    m.ssl_days_remaining ??
    numOr(tls?.days_remaining) ??
    Math.floor((new Date(expires).getTime() - Date.now()) / 86_400_000);
  const warn =
    m.monitor_type === "tls" ? (numOr(c.warn_days) ?? 14) : (numOr(c.check_tls_expiry_days) ?? 14);
  const st = expiryState(days, warn);
  const issued = str(tls?.not_before);
  const lifetime = issued ? (new Date(expires).getTime() - new Date(issued).getTime()) / 86_400_000 : 90;
  const issuer = m.ssl_issuer ?? str(tls?.issuer);
  const subject = str(tls?.subject);
  const chain = numOr(tls?.chain_length);
  const alertAt =
    m.monitor_type === "tls"
      ? `${numOr(c.warn_days) ?? 14} and ${numOr(c.critical_days) ?? 3} days left`
      : numOr(c.check_tls_expiry_days) != null
        ? `${c.check_tls_expiry_days} days left`
        : null;
  return (
    <SideCard
      title="TLS certificate"
      aside={<StatusText state={st} label={EXPIRY_LABEL[st] ?? "Unknown"} />}
    >
      <BigFigure value={days <= 0 ? "0" : formatCount(days)} unit={days === 1 ? "day left" : "days left"} />
      <div className="mon-meter mt-3" aria-hidden="true">
        <span
          style={{
            width: `${Math.max(2, Math.min(100, (Math.max(days, 0) / Math.max(lifetime, 1)) * 100))}%`,
            backgroundColor: `var(--st-${st === "degraded" ? "warn" : st === "down" ? "down" : "up"})`,
          }}
        />
      </div>
      <div className="mt-4">
        <Rows
          rows={[
            ["Expires", formatDateTime(expires), true],
            subject && ["Subject", <span key="v" title={subject} className="pg-num">{commonName(subject)}</span>],
            issuer && ["Issuer", <span key="v" title={issuer}>{commonName(issuer)}</span>],
            chain != null && ["Chain", plural(chain, "certificate")],
            alertAt && ["Alert at", alertAt],
          ]}
        />
      </div>
    </SideCard>
  );
}

function DomainCard({ monitor: m, meta }: { monitor: MonitorItem; meta: Json }) {
  if (m.monitor_type !== "rdap") return null;
  const c = m.config as Json;
  const expires = str(meta.expires_at);
  const days = numOr(meta.days_remaining);
  if (!expires && days == null) return null;
  const st = expiryState(days, numOr(c.warn_days) ?? 14);
  const statuses = Array.isArray(meta.rdap_status) ? (meta.rdap_status as unknown[]).map(String) : [];
  return (
    <SideCard title="Domain registration" aside={<StatusText state={st} label={EXPIRY_LABEL[st] ?? "Unknown"} />}>
      {days != null && <BigFigure value={formatCount(Math.max(days, 0))} unit={days === 1 ? "day left" : "days left"} />}
      <div className="mt-4">
        <Rows
          rows={[
            str(meta.domain) && ["Domain", String(meta.domain), true],
            expires && ["Expires", formatDateTime(expires), true],
            statuses.length > 0 && ["Registry", capitalize(statuses.join(", "))],
            ["Alert at", `${numOr(c.warn_days) ?? 14} and ${numOr(c.critical_days) ?? 3} days left`],
          ]}
        />
      </div>
    </SideCard>
  );
}

/** What the last successful result reported, for kinds that report more than a latency. */
function ResultCard({ type, meta }: { type: string; meta: Json }) {
  if (type === "dns") {
    const records = Array.isArray(meta.records) ? (meta.records as unknown[]).map(String) : [];
    if (records.length === 0) return null;
    return (
      <SideCard
        title="Last answer"
        aside={str(meta.record_type) && <span className="pg-chip">{String(meta.record_type)}</span>}
      >
        <ul className="space-y-1">
          {records.map((r) => (
            <li key={r} className="pg-num break-all text-[13px]">
              {r}
            </li>
          ))}
        </ul>
      </SideCard>
    );
  }
  if (type === "icmp") {
    const loss = numOr(meta.packet_loss_pct);
    const avg = numOr(meta.avg_ms);
    if (loss == null && avg == null) return null;
    return (
      <SideCard title="Last ping">
        <Rows
          rows={[
            avg != null && ["Average round trip", formatMs(avg), true],
            loss != null && ["Packet loss", `${loss.toFixed(loss % 1 ? 1 : 0)}%`, true],
            numOr(meta.count) != null && ["Packets sent", String(meta.count), true],
          ]}
        />
      </SideCard>
    );
  }
  return null;
}

function GameCard({ type, meta }: { type: string; meta: Json }) {
  const online = numOr(meta.players_online);
  const max = numOr(meta.players_max);
  const motdRaw = str(meta.motd) ?? str(meta.hostname) ?? str(meta.name);
  const motd = motdRaw ? stripMinecraftFormatting(motdRaw) : null;
  const motdLabel = type === "fivem" ? "Server name" : type === "source_a2s" ? "Server name" : "MOTD";
  return (
    <SideCard
      title="Game server"
      aside={<Gamepad2 className="h-4 w-4" style={{ color: "var(--p-muted)" }} aria-hidden="true" />}
    >
      <p className="text-[12.5px]" style={{ color: "var(--p-muted)" }}>
        Players online
      </p>
      <p className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
        <span className="pg-num text-[30px] font-medium leading-none tracking-tight">{formatCount(online)}</span>
        {max != null && (
          <span className="text-[13px]" style={{ color: "var(--p-muted)" }}>
            of <span className="pg-num">{formatCount(max)}</span>
          </span>
        )}
      </p>
      {online != null && max != null && max > 0 && (
        <div className="mon-meter mt-3" aria-hidden="true">
          <span style={{ width: `${Math.max(1, Math.min(100, (online / max) * 100))}%`, backgroundColor: "var(--p-accent)" }} />
        </div>
      )}
      <div className="mt-4">
        <Rows
          rows={[
            str(meta.version) && ["Version", <span key="v" title={String(meta.version)}>{String(meta.version)}</span>],
            str(meta.map) && ["Map", String(meta.map), true],
            str(meta.gamemode) && ["Game mode", String(meta.gamemode)],
            str(meta.edition) && ["Edition", String(meta.edition)],
            numOr(meta.bots) != null && ["Bots", formatCount(meta.bots as number), true],
          ]}
        />
      </div>
      {motd && (
        <div className="mt-4">
          <p className="text-[12.5px]" style={{ color: "var(--p-muted)" }}>
            {motdLabel}
          </p>
          <p className="mt-1 break-words text-[13px] leading-snug">{motd}</p>
        </div>
      )}
    </SideCard>
  );
}

function CheckingCard({
  monitor: m,
  channels,
  statusPages,
  regionCount,
}: {
  monitor: MonitorItem;
  channels: number;
  statusPages: number | undefined;
  regionCount: number;
}) {
  const c = m.config as Json;
  const heartbeat = m.monitor_type === "heartbeat";
  const codes = Array.isArray(c.expected_status_codes) ? (c.expected_status_codes as unknown[]).join(", ") : null;
  const degraded = numOr(c.degraded_latency_ms);
  return (
    <SideCard
      title="Checking"
      aside={
        <Link to={`/monitors/${m.id}/edit`} className="pg-icon-btn -mr-2" aria-label="Edit checking settings" data-tip="Edit" data-tip-side="top">
          <Pencil className="h-4 w-4" />
        </Link>
      }
    >
      <Rows
        rows={[
          heartbeat
            ? ["Expected push", `every ${every(numOr(c.expected_interval_secs) ?? m.interval_secs)}`, true]
            : ["Interval", `every ${every(m.interval_secs)}`, true],
          heartbeat && numOr(c.grace_secs) != null && ["Grace", every(c.grace_secs as number), true],
          !heartbeat && [
            "Timeout",
            m.timeout_ms % 1000 !== 0 ? `${formatCount(m.timeout_ms)} ms` : `${m.timeout_ms / 1000}s`,
            true,
          ],
          !heartbeat && ["Retries", m.retries === 0 ? "None" : plural(m.retries, "retry", "retries")],
          ["Confirm after", plural(m.confirm_failures, "failure")],
          !heartbeat && [
            "Quorum",
            regionCount > 0
              ? `${m.quorum_min_regions} of ${plural(regionCount, "region")}`
              : plural(m.quorum_min_regions, "region"),
          ],
          !heartbeat && [
            "Regions",
            m.assigned_regions.length > 0 ? (
              <span className="pg-num">{m.assigned_regions.join(", ")}</span>
            ) : (
              "All regions"
            ),
          ],
          HTTP_TYPES.includes(m.monitor_type) && codes && ["Expect", codes, true],
          degraded != null && ["Degraded above", `${formatCount(degraded)} ms`, true],
          ["Alerts to", channels === 0 ? "Every enabled channel" : plural(channels, "channel")],
          statusPages != null && ["Status pages", statusPages === 0 ? "None" : plural(statusPages, "page")],
        ]}
      />
    </SideCard>
  );
}

/* ---------------------------------------------------------------- regions */

/** Regions whose probes should run this monitor: assigned ones, or every probe region. */
function expectedRegions(m: MonitorItem, workers: WorkerItem[]): string[] {
  if (m.monitor_type === "heartbeat") return [];
  const own = workers.filter((w) => w.org_id == null || w.org_id === m.org_id);
  const all = [...new Set(own.map((w) => w.region))];
  return m.assigned_regions.length > 0 ? m.assigned_regions : all;
}

function RegionsPanel({ detail: d, workers }: { detail: MonitorDetail; workers: WorkerItem[] }) {
  const m = d.monitor;
  const expected = expectedRegions(m, workers);
  const names = [
    ...new Set([
      ...d.regions.map((r) => r.region),
      ...d.region_percentiles.map((r) => r.region),
      ...expected,
    ]),
  ].sort((a, b) => {
    const sa = d.regions.some((r) => r.region === a) ? 0 : 1;
    const sb = d.regions.some((r) => r.region === b) ? 0 : 1;
    return sa - sb || a.localeCompare(b);
  });
  if (names.length === 0) return null;
  const probesIn = (region: string) =>
    workers.filter((w) => w.region === region && (w.org_id == null || w.org_id === m.org_id));

  return (
    <section aria-labelledby="regions-heading" className="pg-panel overflow-hidden">
      <div className="pg-panel__head">
        <h2 id="regions-heading" className="pg-section-title">
          Regions
        </h2>
        <span className="text-[12.5px]" style={{ color: "var(--p-muted)" }}>
          {m.monitor_type === "heartbeat" ? "Last 24 hours" : `Quorum ${plural(m.quorum_min_regions, "region")}, last 24 hours`}
        </span>
      </div>
      <table className="pg-table mon-table mon-regions">
        <thead>
          <tr>
            <th scope="col" className="md:pl-4">Region</th>
            <th scope="col">State</th>
            <th scope="col">Probe</th>
            <th scope="col" className="mon-num">Checks</th>
            <th scope="col" className="mon-num">Uptime</th>
            <th scope="col" className="mon-num">p50</th>
            <th scope="col" className="mon-num">p90</th>
            <th scope="col" className="mon-num">p99</th>
            <th scope="col" className="mon-num md:pr-4">Last check</th>
          </tr>
        </thead>
        <tbody>
          {names.map((name) => (
            <RegionRow
              key={name}
              name={name}
              state={d.regions.find((r) => r.region === name)}
              pct={d.region_percentiles.find((r) => r.region === name)}
              probes={probesIn(name)}
              heartbeat={m.monitor_type === "heartbeat"}
            />
          ))}
        </tbody>
      </table>
    </section>
  );
}

function RegionRow({
  name,
  state,
  pct,
  probes,
  heartbeat,
}: {
  name: string;
  state: RegionState | undefined;
  pct: RegionPercentileRow | undefined;
  probes: WorkerItem[];
  heartbeat: boolean;
}) {
  const online = probes.filter((w) => w.online);
  const probeNames = probes.map((w) => w.name).join(", ");
  const checks = pct ? pct.checks_24h : null;

  // No result from this region: say why, in place of the figures.
  if (!state && !pct) {
    const never = probes.length > 0 && probes.every((w) => !w.last_seen_at);
    const lastSeen = probes
      .map((w) => w.last_seen_at)
      .filter((x): x is string => Boolean(x))
      .sort()
      .pop();
    const [label, ui, note]: [string, UiState, string] =
      probes.length === 0
        ? ["No probe", "paused", "No probe is registered in this region, so it has no checks."]
        : online.length === 0
          ? [
              "Probe offline",
              "paused",
              never
                ? `${probeNames} ${probes.length === 1 ? "has" : "have"} not connected yet, so this region has no checks.`
                : `${probeNames} last seen ${lastSeen ? relativeTime(lastSeen) : "a while ago"}.`,
            ]
          : ["No checks yet", "pending", `${probeNames} picks this monitor up on its next sync.`];
    return (
      <tr>
        <td data-cell="region" className="md:pl-4">
          <span className="pg-num">{name}</span>
        </td>
        <td data-cell="state">
          <StatusText state={ui} label={label} />
        </td>
        <td data-cell="probe" colSpan={7} className="text-[13px] md:pr-4" style={{ color: "var(--p-muted)" }}>
          {note}
        </td>
      </tr>
    );
  }

  const ui = state ? uiState(state.status) : "pending";
  const stateWord = state ? undefined : "No current state";
  const up = pct?.uptime_24h ?? null;
  const err = state?.last_error && (state.status === "down" || state.status === "degraded") ? state.last_error : null;
  return (
    <tr>
      <td data-cell="region" className="md:pl-4">
        <span className="pg-num">{name}</span>
      </td>
      <td data-cell="state">
        <span className="flex flex-col gap-0.5 md:py-1.5">
          <StatusText state={ui} label={stateWord} />
          {err && (
            <span
              className="max-w-[260px] truncate text-[12px]"
              style={{ color: ui === "degraded" ? "var(--st-warn)" : "var(--st-down)" }}
              title={err}
            >
              {firstSentence(err)}
            </span>
          )}
        </span>
      </td>
      <td data-cell="probe" className="text-[13px]">
        {heartbeat && name === "heartbeat" ? (
          <span style={{ color: "var(--p-muted)" }}>Push</span>
        ) : probes.length > 0 ? (
          <span className="pg-num" style={{ color: "var(--p-muted)" }}>
            {probes.map((w, i) => (
              <span key={w.id}>
                {i > 0 && ", "}
                {w.name}
                {!w.online && " (offline)"}
              </span>
            ))}
          </span>
        ) : (
          <span style={{ color: "var(--p-muted)" }}>n/a</span>
        )}
      </td>
      <td data-cell="hide-sm" className="mon-num pg-num">
        {formatCount(checks)}
      </td>
      <td data-cell="hide-sm" className="mon-num">
        <span className="inline-flex items-center justify-end gap-2">
          {up != null && (
            <span className="mon-meter hidden w-12 @4xl:block" aria-hidden="true">
              <span style={{ width: `${up}%`, backgroundColor: uptimeTone(up) ?? "var(--st-up)" }} />
            </span>
          )}
          <span className="pg-num" style={{ color: uptimeTone(up) }}>
            {formatPct(up)}
          </span>
        </span>
      </td>
      <td data-cell="hide-sm" className="mon-num pg-num">
        {pct?.p50_ms != null ? formatCount(pct.p50_ms) : "n/a"}
      </td>
      <td data-cell="hide-sm" className="mon-num pg-num">
        {pct?.p90_ms != null ? formatCount(pct.p90_ms) : "n/a"}
      </td>
      <td data-cell="hide-sm" className="mon-num pg-num">
        {pct?.p99_ms != null ? formatCount(pct.p99_ms) : "n/a"}
      </td>
      <td data-cell="hide-sm" className="mon-num pg-num md:pr-4" style={{ color: "var(--p-muted)" }}>
        {state ? (
          <time dateTime={state.last_checked_at} title={formatDateTime(state.last_checked_at)}>
            {relativeTime(state.last_checked_at)}
          </time>
        ) : (
          "n/a"
        )}
      </td>
      <td data-cell="figs" className="text-[12.5px]" style={{ color: "var(--p-muted)" }}>
        <span className="pg-num flex flex-wrap gap-x-3">
          <span>
            <span style={{ color: uptimeTone(up) ?? "var(--p-ink)" }}>{formatPct(up)}</span> up
          </span>
          <span>p50 {pct?.p50_ms != null ? formatCount(pct.p50_ms) : "n/a"}</span>
          <span>p90 {pct?.p90_ms != null ? formatCount(pct.p90_ms) : "n/a"}</span>
          <span>p99 {pct?.p99_ms != null ? formatCount(pct.p99_ms) : "n/a"}</span>
          {state && <span>{relativeTime(state.last_checked_at)}</span>}
        </span>
      </td>
    </tr>
  );
}

/* ---------------------------------------------------------------- check log */

/** A short summary of a successful result's metadata: size, records, players, certificate. */
function resultSummary(meta: Json): string | null {
  const parts: string[] = [];
  const bytes = numOr(meta.body_bytes);
  if (bytes != null) parts.push(bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${formatCount(bytes)} B`);
  if (numOr(meta.players_online) != null) parts.push(`${formatCount(meta.players_online as number)} players`);
  if (Array.isArray(meta.records)) parts.push(plural(meta.records.length, "record"));
  if (numOr(meta.packet_loss_pct) != null) parts.push(`${meta.packet_loss_pct}% loss`);
  const tlsDays = numOr((meta.tls as Json | undefined)?.days_remaining) ?? numOr(meta.days_remaining);
  if (tlsDays != null) parts.push(`${meta.tls ? "TLS " : ""}${tlsDays} days left`);
  return parts.length > 0 ? parts.join(", ") : null;
}

function ChecksPanel({ checks, heartbeat }: { checks: Check[]; heartbeat: boolean }) {
  const max = Math.max(1, ...checks.map((ch) => ch.latency_ms));
  const anyPhases = checks.some((ch) => ch.dns_ms != null || ch.tcp_ms != null || ch.tls_ms != null || ch.ttfb_ms != null);
  return (
    <section aria-labelledby="checks-heading" className="pg-panel overflow-hidden">
      <div className="pg-panel__head flex-wrap">
        <h2 id="checks-heading" className="pg-section-title">
          Recent checks
        </h2>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {anyPhases && (
            <ul className="mon-legend" aria-label="Phase colours">
              {PHASES.map(([key, label, color]) => (
                <li key={key}>
                  <span className="mon-swatch" style={{ background: color }} />
                  {label}
                </li>
              ))}
            </ul>
          )}
          <span className="pg-num text-[12.5px]" style={{ color: "var(--p-muted)" }}>
            Latest {checks.length}
          </span>
        </div>
      </div>
      {checks.length === 0 ? (
        <p className="px-4 py-6 text-[13.5px]" style={{ color: "var(--p-muted)" }}>
          {heartbeat ? "No pushes yet. The first one shows up here as soon as it arrives." : "No checks yet. The first result appears within one interval."}
        </p>
      ) : (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region must be keyboard reachable
        <div className="max-h-[30rem] overflow-y-auto" tabIndex={0} aria-label="Recent check results">
          <table className="pg-table mon-table mon-log table-fixed">
            <colgroup>
              <col className={heartbeat ? "w-[148px]" : "w-[96px]"} />
              <col className="w-[120px]" />
              <col className="w-[80px]" />
              <col className="w-[80px]" />
              {!heartbeat && <col className="w-[22%]" />}
              <col />
            </colgroup>
            <thead className="sticky top-0 z-[1]" style={{ backgroundColor: "var(--p-surface)" }}>
              <tr>
                <th scope="col" className="md:pl-4">Time, UTC</th>
                <th scope="col">Region</th>
                <th scope="col">Result</th>
                <th scope="col" className="mon-num">Latency</th>
                {!heartbeat && <th scope="col">Phases</th>}
                <th scope="col" className="md:pr-4">Detail</th>
              </tr>
            </thead>
            <tbody>
              {checks.map((ch) => (
                <CheckRow key={ch.id} check={ch} max={max} showPhases={!heartbeat} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function CheckRow({ check: ch, max, showPhases }: { check: Check; max: number; showPhases: boolean }) {
  const state = CHECK_STATE[ch.status] ?? "pending";
  const failed = state === "down" || state === "degraded";
  const phases = PHASES.map(([key, label, color]) => [label, color, ch[`${key}_ms` as const]] as const);
  const known = phases.reduce((s, [, , v]) => s + (v ?? 0), 0);
  const rest = Math.max(0, ch.latency_ms - known);
  const width = Math.max(2, (ch.latency_ms / max) * 100);
  const phaseTitle =
    known > 0
      ? phases
          .filter(([, , v]) => v != null)
          .map(([label, , v]) => `${label} ${formatMs(v)}`)
          .join(", ")
      : `Total ${formatMs(ch.latency_ms)}`;
  const summary = failed ? null : resultSummary(ch.metadata ?? {});
  return (
    <tr data-failed={state === "down" ? "true" : undefined}>
      <td data-cell="time" className="pg-num whitespace-nowrap md:pl-4" title={formatDateTime(ch.checked_at)}>
        {utcStamp(ch.checked_at)}
      </td>
      <td data-cell="hide-sm" className="pg-num whitespace-nowrap">
        {ch.region}
      </td>
      <td data-cell="result" className="whitespace-nowrap">
        <span className="pg-state" data-state={state}>
          <StatusGlyph state={state} />
          {ch.status_code != null ? <span className="pg-num">{ch.status_code}</span> : stateLabel(state)}
        </span>
      </td>
      <td data-cell="latency" className="mon-num pg-num whitespace-nowrap">
        {formatMs(ch.latency_ms)}
      </td>
      {showPhases && (
      <td data-cell="phases">
        <div className="mon-phase" style={{ width: `${width}%` }} title={phaseTitle}>
          {known > 0 ? (
            <>
              {phases.map(([label, color, v]) =>
                v != null && v > 0 ? (
                  <span key={label} style={{ flexGrow: v, backgroundColor: color }} />
                ) : null,
              )}
              {rest > 0.5 && <span style={{ flexGrow: rest, backgroundColor: "var(--mon-ph-rest)" }} />}
            </>
          ) : (
            <span style={{ flexGrow: 1, backgroundColor: "var(--mon-ph-rest)" }} />
          )}
        </div>
      </td>
      )}
      <td data-cell="detail" className="text-[12.5px] md:max-w-0 md:pr-4">
        {ch.error ? (
          <span
            className="block truncate"
            style={{ color: state === "degraded" ? "var(--st-warn)" : "var(--st-down)" }}
            title={ch.error}
          >
            <span className="md:hidden pg-num" style={{ color: "var(--p-muted)" }}>
              {ch.region}:{" "}
            </span>
            {firstSentence(ch.error)}
          </span>
        ) : summary ? (
          <span className="pg-num block truncate" style={{ color: "var(--p-muted)" }}>
            <span className="md:hidden">{ch.region}, </span>
            {summary}
          </span>
        ) : (
          <span className="pg-num md:hidden" style={{ color: "var(--p-muted)" }}>
            {ch.region}
          </span>
        )}
      </td>
    </tr>
  );
}

/* ---------------------------------------------------------------- states */

function BackLink() {
  return (
    <Link to="/monitors" className="pg-link text-[14px]">
      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
      <span>Monitors</span>
    </Link>
  );
}

function DetailSkeleton() {
  return (
    <div className="mon-scope @container space-y-4" aria-busy="true" aria-label="Loading monitor">
      <div className="flex flex-col gap-3 @3xl:flex-row @3xl:justify-between">
        <div className="space-y-2.5">
          <div className="flex items-center gap-3">
            <div className="pg-skeleton h-7 w-48" />
            <div className="pg-skeleton h-5 w-20" />
          </div>
          <div className="pg-skeleton h-4 w-80 max-w-full" />
        </div>
        <div className="flex gap-2">
          <div className="pg-skeleton h-9 w-28" />
          <div className="pg-skeleton h-9 w-20" />
          <div className="pg-skeleton h-9 w-16" />
        </div>
      </div>
      <div className="pg-panel overflow-hidden">
        <div className="mon-kpis">
          {Array.from({ length: 6 }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton blocks
            <div key={i} className="pg-kpi gap-2">
              <div className="pg-skeleton h-3 w-16" />
              <div className="pg-skeleton h-6 w-20" />
            </div>
          ))}
        </div>
      </div>
      <div className="mon-grid">
        <div className="space-y-4">
          <div className="pg-panel">
            <div className="pg-panel__head">
              <div className="pg-skeleton h-4 w-28" />
              <div className="pg-skeleton h-7 w-64" />
            </div>
            <div className="p-4">
              <div className="pg-skeleton h-[220px] w-full" />
            </div>
          </div>
          <div className="pg-panel p-4">
            <div className="pg-skeleton h-4 w-40" />
            <div className="pg-skeleton mt-4 h-8 w-full" />
          </div>
        </div>
        <div className="mon-side">
          <div className="pg-panel space-y-3 p-4">
            <div className="pg-skeleton h-4 w-24" />
            {Array.from({ length: 6 }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton blocks
              <div key={i} className="flex justify-between gap-4">
                <div className="pg-skeleton h-3.5 w-20" />
                <div className="pg-skeleton h-3.5 w-24" />
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="pg-panel space-y-3 p-4">
        <div className="pg-skeleton h-4 w-24" />
        {Array.from({ length: 4 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton blocks
          <div key={i} className="pg-skeleton h-6 w-full" />
        ))}
      </div>
    </div>
  );
}

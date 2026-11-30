import {
  ArrowLeft,
  Check,
  Copy,
  Gamepad2,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCw,
  SearchX,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { PageHeader } from "../components/PageHeader";
import { StatusBadge } from "../components/StatusBadge";
import { type MonitorDetail, api } from "../lib/api";
import { getMonitorTypeMeta } from "../lib/monitor-types";

type ChartMode = "recent" | "percentiles" | "phases";

const CHART_TABS = [
  ["recent", "Recent checks"],
  ["percentiles", "Percentiles"],
  ["phases", "Phases"],
] as const;

/** Series colors come from the status tokens so they follow the active theme. */
const SERIES = {
  primary: "var(--st-up)",
  info: "var(--st-info)",
  warn: "var(--st-warn)",
  down: "var(--st-down)",
} as const;

const LEGENDS: Record<ChartMode, Array<[string, string]>> = {
  recent: [
    ["Total", SERIES.primary],
    ["TTFB", SERIES.info],
    ["TCP", SERIES.warn],
  ],
  percentiles: [
    ["P50", SERIES.primary],
    ["P90", SERIES.info],
    ["P99", SERIES.warn],
  ],
  phases: [
    ["DNS", SERIES.primary],
    ["TCP", SERIES.warn],
    ["TLS", SERIES.down],
    ["TTFB", SERIES.info],
  ],
};

const hhmm = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const stamp = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const dayLabel = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

const axisProps = {
  stroke: "var(--p-muted)",
  fontSize: 12,
  fontFamily: "var(--font-mono)",
  tickLine: false,
} as const;

/**
 * Time axis with explicit, evenly spaced ticks. Recharts' own time-scale ticks repeat values
 * on narrow screens (React duplicate-key errors at 390px). When the range spans more than
 * a day, the first tick and each tick on a new day show the date instead of the time, so
 * "14:00" never appears twice without context.
 */
function timeAxis(points: Array<{ ts: number }>) {
  const first = points[0]?.ts ?? 0;
  const last = points[points.length - 1]?.ts ?? 0;
  const ticks =
    last > first
      ? Array.from({ length: 5 }, (_, i) => Math.round(first + ((last - first) * i) / 4))
      : [first];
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
    domain: ["dataMin", "dataMax"] as [string, string],
    ticks,
    tickFormatter,
    minTickGap: 24,
    tickMargin: 8,
  } as const;
}

const tooltipProps = {
  contentStyle: {
    backgroundColor: "var(--p-surface-2)",
    borderColor: "var(--p-line-strong)",
    borderRadius: "var(--r-sm)",
    fontSize: "13px",
    fontFamily: "var(--font-mono)",
    color: "var(--p-ink)",
  },
  labelStyle: { color: "var(--p-muted)" },
  labelFormatter: (v: number) => stamp.format(v),
  cursor: { stroke: "var(--p-line-strong)" },
} as const;

/** `check_results.status` smallint, as stored by the server (`CheckStatus::as_smallint`). */
const CHECK_STATUS: Record<number, string> = {
  0: "down",
  1: "up",
  2: "degraded",
  3: "pending",
  4: "maintenance",
};

const ms = (v: number | null | undefined) => (v != null ? `${Math.round(v)} ms` : "n/a");

export function MonitorDetailPage({ liveTick }: { liveTick: number }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [detail, setDetail] = useState<MonitorDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [chartMode, setChartMode] = useState<ChartMode>("recent");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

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

  if (!detail) {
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
                {loadError}. Check that the server is reachable.
              </EmptyState>
            )}
          </section>
        </div>
      );
    }
    return <DetailSkeleton />;
  }

  const m = detail.monitor;
  const meta = getMonitorTypeMeta(m.monitor_type);
  const latestMeta = detail.regions[0]?.last_metadata ?? detail.recent_checks[0]?.metadata ?? {};

  const chartData = [...detail.recent_checks].reverse().map((c) => ({
    ts: new Date(c.checked_at).getTime(),
    total: Number(c.latency_ms.toFixed(1)),
    dns: c.dns_ms != null ? Number(c.dns_ms.toFixed(1)) : 0,
    tcp: c.tcp_ms != null ? Number(c.tcp_ms.toFixed(1)) : 0,
    tls: c.tls_ms != null ? Number(c.tls_ms.toFixed(1)) : 0,
    ttfb: c.ttfb_ms != null ? Number(c.ttfb_ms.toFixed(1)) : 0,
  }));

  const bucketChartData = detail.latency_buckets.map((b) => ({
    ts: new Date(b.bucket).getTime(),
    p50: b.p50_ms != null ? Number(b.p50_ms.toFixed(1)) : 0,
    p90: b.p90_ms != null ? Number(b.p90_ms.toFixed(1)) : 0,
    p99: b.p99_ms != null ? Number(b.p99_ms.toFixed(1)) : 0,
    dns: b.avg_dns_ms != null ? Number(b.avg_dns_ms.toFixed(1)) : 0,
    tcp: b.avg_tcp_ms != null ? Number(b.avg_tcp_ms.toFixed(1)) : 0,
    tls: b.avg_tls_ms != null ? Number(b.avg_tls_ms.toFixed(1)) : 0,
    ttfb: b.avg_ttfb_ms != null ? Number(b.avg_ttfb_ms.toFixed(1)) : 0,
  }));

  const isGame = ["minecraft_java", "minecraft_bedrock", "source_a2s", "fivem"].includes(
    m.monitor_type,
  );

  const sslTone =
    m.ssl_days_remaining == null
      ? "var(--p-muted)"
      : m.ssl_days_remaining <= 7
        ? "var(--st-down)"
        : m.ssl_days_remaining <= 14
          ? "var(--st-warn)"
          : "var(--st-up)";

  const handleTogglePause = async () => {
    try {
      await api(`/api/v1/monitors/${m.id}`, {
        method: "PATCH",
        body: JSON.stringify({ paused: !m.paused }),
      });
      setActionMsg(m.paused ? "Monitoring resumed." : "Monitoring paused.");
      load();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : "Could not update the monitor.");
    }
  };

  const handleTrigger = async () => {
    try {
      await api(`/api/v1/monitors/${m.id}/trigger`, { method: "POST" });
      setActionMsg("Check queued. Results appear below within a few seconds.");
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : "Could not queue the check.");
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await api(`/api/v1/monitors/${m.id}`, { method: "DELETE" });
      navigate("/monitors");
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : "Could not delete the monitor.");
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  const percentileCells: Array<[string, string, string?]> = [
    [
      "Uptime, 24h",
      detail.uptime_24h != null ? `${detail.uptime_24h.toFixed(2)}%` : "n/a",
      `30 days: ${detail.uptime_30d != null ? `${detail.uptime_30d.toFixed(2)}%` : "n/a"}`,
    ],
    ["Median (P50)", ms(detail.p50_latency_24h), `Average: ${ms(detail.avg_latency_24h)}`],
    ["P90 latency", ms(detail.p90_latency_24h)],
    ["P95 latency", ms(detail.p95_latency_24h)],
    ["P99 tail", ms(detail.p99_latency_24h)],
  ];

  return (
    <div className="pg-enter space-y-6">
      <PageHeader
        eyebrow={<BackLink />}
        title={m.name}
        description={
          <span className="flex flex-col gap-2">
            <span className="flex flex-wrap items-center gap-2">
              <span className="pg-chip">{meta.label}</span>
              <StatusBadge status={m.status} paused={m.paused} />
            </span>
            <span className="font-mono text-[13px] tabular-nums">
              Every {m.interval_secs}s, timeout {m.timeout_ms} ms
              {m.monitor_type !== "heartbeat" && (
                <>
                  , {m.retries === 0 ? "no retries" : `${m.retries} ${m.retries === 1 ? "retry" : "retries"}`}
                </>
              )}
              , quorum {m.quorum_min_regions} region{m.quorum_min_regions === 1 ? "" : "s"}, alert
              after {m.confirm_failures} failure{m.confirm_failures === 1 ? "" : "s"}
              {typeof m.config.degraded_latency_ms === "number" && (
                <>, degraded above {m.config.degraded_latency_ms} ms</>
              )}
            </span>
          </span>
        }
        actions={
          <>
            {m.monitor_type !== "heartbeat" && !m.paused && (
              <button type="button" onClick={handleTrigger} className="pg-btn pg-btn--secondary">
                <RefreshCw className="h-4 w-4" />
                <span>Check now</span>
              </button>
            )}
            <button type="button" onClick={handleTogglePause} className="pg-btn pg-btn--secondary">
              {m.paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
              <span>{m.paused ? "Resume" : "Pause"}</span>
            </button>
            <Link
              to={`/monitors/${m.id}/edit`}
              aria-label="Edit monitor"
              className="pg-btn pg-btn--secondary"
            >
              <Pencil className="h-4 w-4" />
              <span className="hidden sm:inline">Edit</span>
            </Link>
            <Menu
              label={`More actions for ${m.name}`}
              triggerLabel="More actions"
              triggerClassName="pg-icon-btn"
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
          </>
        }
      />

      <div role="status" aria-live="polite" className="empty:hidden">
        {actionMsg && (
          <div className="pg-panel-subtle flex items-center justify-between gap-3 py-1.5 pl-4 pr-2 text-[14px]">
            <span>{actionMsg}</span>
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

      {detail.heartbeat_url && (
        <section
          aria-labelledby="hb-heading"
          className="rounded-[var(--r-lg)] border p-5"
          style={{ borderColor: "var(--st-info-line)", backgroundColor: "var(--st-info-bg)" }}
        >
          <h2 id="hb-heading" className="pg-section-title" style={{ color: "var(--st-info)" }}>
            Heartbeat push endpoint
          </h2>
          <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
            Call this URL from cron, systemd or CI after every successful run.
          </p>
          <div className="mt-3 flex items-center gap-2">
            <code
              className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-[var(--r-sm)] border px-3.5 py-2.5 font-mono text-[13px]"
              style={{
                backgroundColor: "var(--p-bg)",
                borderColor: "var(--p-line)",
                color: "var(--p-accent)",
              }}
            >
              curl -fsS -m 10 {detail.heartbeat_url}
            </code>
            <button
              type="button"
              aria-label={copied ? "Copied" : "Copy curl command"}
              title={copied ? "Copied" : "Copy curl command"}
              onClick={() => {
                navigator.clipboard.writeText(`curl -fsS -m 10 ${detail.heartbeat_url}`);
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              }}
              className="pg-btn pg-btn--secondary h-11 w-11 shrink-0 p-0"
            >
              {copied ? (
                <Check className="h-4 w-4" style={{ color: "var(--p-accent)" }} />
              ) : (
                <Copy className="h-4 w-4" />
              )}
            </button>
          </div>
        </section>
      )}

      {m.ssl_expires_at && (
        <section className="pg-panel flex items-start gap-3 px-5 py-4">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" style={{ color: sslTone }} />
          <div className="min-w-0">
            <h2 className="text-[15px] font-medium">
              TLS certificate:{" "}
              <span className="font-mono" style={{ color: sslTone }}>
                {m.ssl_days_remaining != null
                  ? m.ssl_days_remaining <= 0
                    ? "expired"
                    : `${m.ssl_days_remaining} days left`
                  : "tracked"}
              </span>
            </h2>
            <p className="mt-1 break-words text-[13px]" style={{ color: "var(--p-muted)" }}>
              Expires {new Date(m.ssl_expires_at).toLocaleDateString()}. Issuer{" "}
              <span className="font-mono">{m.ssl_issuer ?? "verified chain"}</span>. Alerts at 30,
              14, 7 and 1 day before expiry.
            </p>
          </div>
        </section>
      )}

      {isGame && Object.keys(latestMeta).length > 0 && (
        <section
          aria-labelledby="game-heading"
          className="rounded-[var(--r-lg)] border p-5"
          style={{ borderColor: "var(--st-up-line)", backgroundColor: "var(--st-up-bg)" }}
        >
          <h2
            id="game-heading"
            className="mb-3 flex items-center gap-2 text-[15px] font-medium"
            style={{ color: "var(--st-up)" }}
          >
            <Gamepad2 className="h-4 w-4" aria-hidden="true" />
            Live game server telemetry
          </h2>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <dt className="text-[13px]" style={{ color: "var(--p-muted)" }}>
                Players online
              </dt>
              <dd className="mt-1 font-mono text-[20px] font-medium tabular-nums">
                {String(latestMeta.players_online ?? 0)} of {String(latestMeta.players_max ?? 0)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[13px]" style={{ color: "var(--p-muted)" }}>
                Version or map
              </dt>
              <dd className="mt-1 truncate font-mono text-[15px] font-medium">
                {String(latestMeta.map ?? latestMeta.version ?? "n/a")}
              </dd>
            </div>
            <div className="col-span-2 min-w-0">
              <dt className="text-[13px]" style={{ color: "var(--p-muted)" }}>
                MOTD or hostname
              </dt>
              <dd className="mt-1 truncate text-[15px] font-medium">
                {String(latestMeta.motd ?? latestMeta.hostname ?? latestMeta.name ?? "n/a")}
              </dd>
            </div>
          </dl>
        </section>
      )}

      {/* Stats strip */}
      <section aria-label="Last 24 hours">
        <dl
          className="pg-panel grid grid-cols-2 gap-px overflow-hidden lg:grid-cols-5"
          style={{ backgroundColor: "var(--p-line)" }}
        >
          {percentileCells.map(([label, value, foot], i) => (
            <div
              key={label}
              className={`p-4 sm:p-5 ${i === percentileCells.length - 1 ? "col-span-2 lg:col-span-1" : ""}`}
              style={{ backgroundColor: "var(--p-surface)" }}
            >
              <dt className="text-[13px]" style={{ color: "var(--p-muted)" }}>
                {label}
              </dt>
              <dd className="mt-2 font-mono text-[24px] font-medium leading-none tabular-nums sm:text-[26px]">
                {value}
              </dd>
              {foot && (
                <dd
                  className="mt-2 font-mono text-[12px] tabular-nums"
                  style={{ color: "var(--p-muted)" }}
                >
                  {foot}
                </dd>
              )}
            </div>
          ))}
        </dl>
      </section>

      {/* 90-day daily uptime */}
      <section aria-labelledby="daily-heading" className="pg-panel p-5">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="daily-heading" className="pg-section-title">
            Daily uptime, last 90 days
          </h2>
          <span className="font-mono text-[13px]" style={{ color: "var(--p-muted)" }}>
            {detail.daily_bars.length} day{detail.daily_bars.length === 1 ? "" : "s"} recorded
          </span>
        </div>
        {detail.daily_bars.length === 0 ? (
          <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
            Waiting for the first check results.
          </p>
        ) : (
          <>
            <div
              className="flex h-8 items-end gap-px sm:gap-[2px]"
              role="img"
              aria-label={`Daily uptime for ${m.name} over ${detail.daily_bars.length} days`}
            >
              {detail.daily_bars.map((b) => (
                <div
                  key={b.day}
                  title={`${new Date(b.day).toLocaleDateString()}: ${b.uptime_pct.toFixed(2)}% (${b.total_checks} checks, avg ${Math.round(b.avg_latency_ms)} ms)`}
                  className="h-full min-w-0 flex-1 rounded-[1px] opacity-85 transition-opacity hover:opacity-100"
                  style={{
                    backgroundColor:
                      b.uptime_pct >= 99.5
                        ? "var(--st-up)"
                        : b.uptime_pct >= 95
                          ? "var(--st-warn)"
                          : "var(--st-down)",
                  }}
                />
              ))}
            </div>
            <div
              className="mt-2 flex justify-between font-mono text-[12px]"
              style={{ color: "var(--p-muted)" }}
            >
              <span>{new Date(detail.daily_bars[0].day).toLocaleDateString()}</span>
              <span>Today</span>
            </div>
          </>
        )}
      </section>

      {/* Latency chart */}
      <section aria-labelledby="latency-heading" className="pg-panel p-5">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 id="latency-heading" className="pg-section-title">
              Response latency (ms)
            </h2>
            <ul className="mt-2 flex flex-wrap items-center gap-4 font-mono text-[12px]">
              {LEGENDS[chartMode].map(([label, color]) => (
                <li key={label} className="flex items-center gap-1.5">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: color }}
                    aria-hidden="true"
                  />
                  {label}
                </li>
              ))}
            </ul>
          </div>

          <div className="pg-segmented self-start" role="tablist" aria-label="Latency view">
            {CHART_TABS.map(([mode, label]) => (
              <button
                key={mode}
                id={`latency-tab-${mode}`}
                type="button"
                role="tab"
                aria-selected={chartMode === mode}
                aria-controls="latency-panel"
                tabIndex={chartMode === mode ? 0 : -1}
                onClick={() => setChartMode(mode)}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                  e.preventDefault();
                  const idx = CHART_TABS.findIndex(([k]) => k === mode);
                  const next =
                    CHART_TABS[
                      (idx + (e.key === "ArrowRight" ? 1 : -1) + CHART_TABS.length) %
                        CHART_TABS.length
                    ][0];
                  setChartMode(next);
                  document.getElementById(`latency-tab-${next}`)?.focus();
                }}
                className="pg-segmented__item"
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div
          id="latency-panel"
          role="tabpanel"
          aria-labelledby={`latency-tab-${chartMode}`}
          className="-mx-2 h-64 sm:mx-0"
        >
          {chartMode === "recent" ? (
            chartData.length === 0 ? (
              <ChartEmpty>No checks recorded yet.</ChartEmpty>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 8, right: 24, left: -8, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--p-line)" vertical={false} />
                  <XAxis {...timeAxis(chartData)} />
                  <YAxis {...axisProps} width={44} />
                  <Tooltip {...tooltipProps} />
                  <Area
                    type="monotone"
                    dataKey="total"
                    name="Total ms"
                    stroke={SERIES.primary}
                    strokeWidth={2}
                    fill={SERIES.primary}
                    fillOpacity={0.16}
                  />
                  <Area
                    type="monotone"
                    dataKey="ttfb"
                    name="TTFB ms"
                    stroke={SERIES.info}
                    strokeWidth={1.5}
                    fill={SERIES.info}
                    fillOpacity={0.1}
                  />
                  <Area
                    type="monotone"
                    dataKey="tcp"
                    name="TCP ms"
                    stroke={SERIES.warn}
                    strokeWidth={1.5}
                    fill={SERIES.warn}
                    fillOpacity={0.08}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )
          ) : bucketChartData.length === 0 ? (
            <ChartEmpty>Waiting for the first 15-minute aggregate.</ChartEmpty>
          ) : chartMode === "percentiles" ? (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={bucketChartData} margin={{ top: 8, right: 24, left: -8, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--p-line)" vertical={false} />
                <XAxis {...timeAxis(bucketChartData)} />
                <YAxis {...axisProps} width={44} />
                <Tooltip {...tooltipProps} />
                <Area
                  type="monotone"
                  dataKey="p99"
                  name="P99 ms"
                  stroke={SERIES.warn}
                  strokeWidth={1.5}
                  fill={SERIES.warn}
                  fillOpacity={0.08}
                />
                <Area
                  type="monotone"
                  dataKey="p90"
                  name="P90 ms"
                  stroke={SERIES.info}
                  strokeWidth={1.5}
                  fill={SERIES.info}
                  fillOpacity={0.12}
                />
                <Area
                  type="monotone"
                  dataKey="p50"
                  name="P50 ms"
                  stroke={SERIES.primary}
                  strokeWidth={2}
                  fill={SERIES.primary}
                  fillOpacity={0.18}
                />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bucketChartData} margin={{ top: 8, right: 24, left: -8, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--p-line)" vertical={false} />
                <XAxis {...timeAxis(bucketChartData)} padding={{ left: 8, right: 8 }} />
                <YAxis {...axisProps} width={44} />
                <Tooltip {...tooltipProps} cursor={{ fill: "var(--p-hover)" }} />
                <Bar dataKey="dns" stackId="phase" name="DNS ms" fill={SERIES.primary} />
                <Bar dataKey="tcp" stackId="phase" name="TCP ms" fill={SERIES.warn} />
                <Bar dataKey="tls" stackId="phase" name="TLS ms" fill={SERIES.down} />
                <Bar dataKey="ttfb" stackId="phase" name="TTFB ms" fill={SERIES.info} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>

      {/* Regions */}
      {detail.regions.length > 0 && (
        <section aria-labelledby="regions-heading" className="pg-panel overflow-hidden">
          <div className="border-b px-5 py-3.5" style={{ borderColor: "var(--p-line)" }}>
            <h2 id="regions-heading" className="pg-section-title">
              Regions
            </h2>
            <p className="mt-0.5 text-[13px]" style={{ color: "var(--p-muted)" }}>
              Current state per probe region with 24h latency percentiles.
            </p>
          </div>
          <ul className="divide-y" style={{ borderColor: "var(--p-line)" }}>
            {detail.regions.map((r) => {
              const rp = detail.region_percentiles.find((x) => x.region === r.region);
              return (
                <li
                  key={r.region}
                  className="grid grid-cols-1 gap-3 px-5 py-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-center md:gap-6"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-3 md:justify-start">
                      <span className="font-mono text-[15px] font-medium">{r.region}</span>
                      <span className="md:hidden">
                        <StatusBadge status={r.status} />
                      </span>
                    </div>
                    {rp && (
                      <dl className="mt-2 grid grid-cols-3 gap-x-4 gap-y-1 font-mono text-[13px] tabular-nums sm:flex sm:flex-wrap sm:gap-x-5">
                        {(
                          [
                            ["P50", ms(rp.p50_ms)],
                            ["P90", ms(rp.p90_ms)],
                            ["P95", ms(rp.p95_ms)],
                            ["P99", ms(rp.p99_ms)],
                            ["Up", rp.uptime_24h != null ? `${rp.uptime_24h.toFixed(2)}%` : "n/a"],
                          ] as const
                        ).map(([k, v]) => (
                          <div key={k} className="flex gap-1.5">
                            <dt style={{ color: "var(--p-muted)" }}>{k}</dt>
                            <dd>{v}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                    {r.last_error && (
                      <p
                        className="mt-1.5 break-words text-[13px]"
                        style={{ color: r.status === "degraded" ? "var(--st-warn)" : "var(--st-down)" }}
                      >
                        {r.last_error}
                      </p>
                    )}
                  </div>
                  <div
                    className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[13px] tabular-nums"
                    style={{ color: "var(--p-muted)" }}
                  >
                    <span>
                      Last{" "}
                      <span style={{ color: "var(--p-ink)" }}>{ms(r.last_latency_ms)}</span>
                    </span>
                    <time dateTime={r.last_checked_at}>{stamp.format(new Date(r.last_checked_at))}</time>
                    <span className="hidden md:inline-flex">
                      <StatusBadge status={r.status} />
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Recent checks */}
      <section aria-labelledby="checks-heading" className="pg-panel overflow-hidden">
        <div
          className="flex flex-wrap items-baseline justify-between gap-2 border-b px-5 py-3.5"
          style={{ borderColor: "var(--p-line)" }}
        >
          <h2 id="checks-heading" className="pg-section-title">
            Recent checks
          </h2>
          <span className="font-mono text-[13px]" style={{ color: "var(--p-muted)" }}>
            Latest {detail.recent_checks.length}
          </span>
        </div>
        {detail.recent_checks.length === 0 ? (
          <p className="px-5 py-6 text-[14px]" style={{ color: "var(--p-muted)" }}>
            No checks yet. The first result appears within one interval.
          </p>
        ) : (
          // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region must be keyboard reachable
          <ul
            className="max-h-[28rem] divide-y overflow-y-auto"
            style={{ borderColor: "var(--p-line)" }}
            tabIndex={0}
            aria-label="Recent check results"
          >
            {detail.recent_checks.map((c) => (
              <li
                key={c.id}
                className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 px-5 py-3 text-[13px] sm:flex sm:flex-wrap sm:justify-between"
                style={{ borderColor: "var(--p-line)" }}
              >
                <div className="contents sm:flex sm:min-w-0 sm:flex-wrap sm:items-center sm:gap-3">
                  <StatusBadge
                    status={CHECK_STATUS[c.status] ?? "pending"}
                  />
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="font-mono">{c.region}</span>
                    {c.status_code != null && <span className="pg-chip">HTTP {c.status_code}</span>}
                  </span>
                  {c.error && (
                    <span
                      className="col-span-2 break-words sm:col-span-1"
                      style={{ color: c.status === 2 ? "var(--st-warn)" : "var(--st-down)" }}
                    >
                      {c.error}
                    </span>
                  )}
                </div>
                <div
                  className="col-span-2 flex items-center gap-4 font-mono tabular-nums"
                  style={{ color: "var(--p-muted)" }}
                >
                  <span style={{ color: "var(--p-ink)" }}>{c.latency_ms.toFixed(1)} ms</span>
                  <time dateTime={c.checked_at}>{stamp.format(new Date(c.checked_at))}</time>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Dialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete ${m.name}?`}
        description="Probes stop checking it and its history, regional state and status page entries are removed. This cannot be undone."
      >
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => setConfirmDelete(false)}
            className="pg-btn pg-btn--secondary"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleDelete}
            disabled={deleting}
            className="pg-btn pg-btn--danger"
          >
            <Trash2 className="h-4 w-4" />
            <span>{deleting ? "Deleting..." : "Delete monitor"}</span>
          </button>
        </div>
      </Dialog>
    </div>
  );
}

function BackLink() {
  return (
    <Link to="/monitors" className="pg-link text-[14px]">
      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
      <span>Monitors</span>
    </Link>
  );
}

function ChartEmpty({ children }: { children: string }) {
  return (
    <div
      className="flex h-full items-center justify-center text-[14px]"
      style={{ color: "var(--p-muted)" }}
    >
      {children}
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading monitor">
      <div className="space-y-3">
        <div className="pg-skeleton h-4 w-24" />
        <div className="pg-skeleton h-8 w-56" />
        <div className="pg-skeleton h-4 w-80 max-w-full" />
      </div>
      <div className="pg-panel grid grid-cols-2 gap-4 p-5 lg:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton blocks
          <div key={i} className="space-y-3">
            <div className="pg-skeleton h-3 w-20" />
            <div className="pg-skeleton h-6 w-24" />
          </div>
        ))}
      </div>
      <div className="pg-panel p-5">
        <div className="pg-skeleton h-4 w-44" />
        <div className="pg-skeleton mt-4 h-8 w-full" />
      </div>
      <div className="pg-panel p-5">
        <div className="pg-skeleton h-4 w-40" />
        <div className="pg-skeleton mt-4 h-56 w-full" />
      </div>
    </div>
  );
}

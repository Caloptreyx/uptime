import {
  ArrowLeft,
  Check,
  Copy,
  Gamepad2,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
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
import { StatusBadge } from "../components/StatusBadge";
import { type MonitorDetail, api } from "../lib/api";
import { getMonitorTypeMeta } from "../lib/monitor-types";

type ChartMode = "recent" | "percentiles" | "phases";

export function MonitorDetailPage({ liveTick }: { liveTick: number }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [detail, setDetail] = useState<MonitorDetail | null>(null);
  const [copied, setCopied] = useState(false);
  const [chartMode, setChartMode] = useState<ChartMode>("recent");

  const load = () => {
    if (!id) return;
    api<MonitorDetail>(`/api/v1/monitors/${id}?limit=80`)
      .then(setDetail)
      .catch(() => {});
  };

  useEffect(load, [id, liveTick]);

  if (!detail) {
    return (
      <div
        className="py-12 text-[15px]"
        style={{ color: "var(--p-muted)" }}
      >
        Loading monitor telemetry...
      </div>
    );
  }

  const m = detail.monitor;
  const meta = getMonitorTypeMeta(m.monitor_type);
  const latestMeta =
    detail.regions[0]?.last_metadata ?? detail.recent_checks[0]?.metadata ?? {};

  const chartData = [...detail.recent_checks].reverse().map((c) => ({
    time: new Date(c.checked_at).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }),
    total: Number(c.latency_ms.toFixed(1)),
    dns: c.dns_ms != null ? Number(c.dns_ms.toFixed(1)) : 0,
    tcp: c.tcp_ms != null ? Number(c.tcp_ms.toFixed(1)) : 0,
    tls: c.tls_ms != null ? Number(c.tls_ms.toFixed(1)) : 0,
    ttfb: c.ttfb_ms != null ? Number(c.ttfb_ms.toFixed(1)) : 0,
  }));

  const bucketChartData = detail.latency_buckets.map((b) => ({
    time: new Date(b.bucket).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    }),
    p50: b.p50_ms != null ? Number(b.p50_ms.toFixed(1)) : 0,
    p90: b.p90_ms != null ? Number(b.p90_ms.toFixed(1)) : 0,
    p99: b.p99_ms != null ? Number(b.p99_ms.toFixed(1)) : 0,
    dns: b.avg_dns_ms != null ? Number(b.avg_dns_ms.toFixed(1)) : 0,
    tcp: b.avg_tcp_ms != null ? Number(b.avg_tcp_ms.toFixed(1)) : 0,
    tls: b.avg_tls_ms != null ? Number(b.avg_tls_ms.toFixed(1)) : 0,
    ttfb: b.avg_ttfb_ms != null ? Number(b.avg_ttfb_ms.toFixed(1)) : 0,
  }));

  const isGame = [
    "minecraft_java",
    "minecraft_bedrock",
    "source_a2s",
    "fivem",
  ].includes(m.monitor_type);

  const sslTone =
    m.ssl_days_remaining == null
      ? "var(--p-muted)"
      : m.ssl_days_remaining <= 7
        ? "var(--st-down)"
        : m.ssl_days_remaining <= 14
          ? "var(--st-warn)"
          : "var(--st-up)";

  const handleTogglePause = async () => {
    await api(`/api/v1/monitors/${m.id}`, {
      method: "PATCH",
      body: JSON.stringify({ paused: !m.paused }),
    });
    load();
  };

  const handleTrigger = async () => {
    await api(`/api/v1/monitors/${m.id}/trigger`, { method: "POST" });
  };

  const handleDelete = async () => {
    if (!confirm(`Delete monitor "${m.name}"?`)) return;
    await api(`/api/v1/monitors/${m.id}`, { method: "DELETE" });
    navigate("/monitors");
  };

  return (
    <div className="pg-enter space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <Link
            to="/monitors"
            aria-label="Back to monitors"
            className="pg-btn pg-btn--secondary h-11 w-11 p-0"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[26px] leading-[1.1] sm:text-[32px]">
                {m.name}
              </h1>
              <span className="pg-chip">{meta.label}</span>
              <StatusBadge status={m.status} paused={m.paused} />
            </div>
            <p
              className="mt-1.5 font-mono text-[13px]"
              style={{ color: "var(--p-muted)" }}
            >
              Interval {m.interval_secs}s · Timeout {m.timeout_ms} ms · Quorum{" "}
              {m.quorum_min_regions} region
              {m.quorum_min_regions === 1 ? "" : "s"} · Confirm{" "}
              {m.confirm_failures} failure
              {m.confirm_failures === 1 ? "" : "s"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {m.monitor_type !== "heartbeat" && (
            <button
              type="button"
              onClick={handleTrigger}
              className="pg-btn pg-btn--secondary pg-btn--compact"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Check now</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleTogglePause}
            className="pg-btn pg-btn--secondary pg-btn--compact"
          >
            {m.paused ? (
              <Play className="h-3.5 w-3.5" />
            ) : (
              <Pause className="h-3.5 w-3.5" />
            )}
            <span>{m.paused ? "Resume" : "Pause"}</span>
          </button>
          <button
            type="button"
            onClick={handleDelete}
            className="pg-btn pg-btn--danger pg-btn--compact"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Delete</span>
          </button>
        </div>
      </div>

      {/* Heartbeat Endpoint Widget */}
      {detail.heartbeat_url && (
        <section
          className="rounded-[8px] border p-5"
          style={{
            borderColor: "var(--st-info-line)",
            backgroundColor: "var(--st-info-bg)",
          }}
        >
          <div
            className="text-[14px] font-medium"
            style={{ color: "var(--st-info)" }}
          >
            Heartbeat push endpoint (cron, systemd, or CI)
          </div>
          <div className="mt-3 flex items-center gap-2">
            <code
              className="flex-1 overflow-x-auto rounded-[4px] border px-3.5 py-2.5 font-mono text-[13px]"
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
              aria-label="Copy heartbeat curl command"
              onClick={() => {
                navigator.clipboard.writeText(
                  `curl -fsS -m 10 ${detail.heartbeat_url}`,
                );
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              }}
              className="pg-btn pg-btn--secondary h-11 w-11 p-0"
            >
              {copied ? (
                <Check
                  className="h-4 w-4"
                  style={{ color: "var(--p-accent)" }}
                />
              ) : (
                <Copy className="h-4 w-4" />
              )}
            </button>
          </div>
        </section>
      )}

      {/* Automatic HTTPS SSL Certificate Tracking */}
      {m.ssl_expires_at && (
        <section className="pg-panel flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="flex items-center gap-3">
            <ShieldCheck className="h-5 w-5 shrink-0" style={{ color: sslTone }} />
            <div>
              <div className="text-[14px] font-medium">
                TLS certificate{" "}
                <span className="font-mono" style={{ color: sslTone }}>
                  {m.ssl_days_remaining != null
                    ? m.ssl_days_remaining <= 0
                      ? "expired"
                      : `${m.ssl_days_remaining} days remaining`
                    : ""}
                </span>
              </div>
              <div
                className="mt-0.5 font-mono text-[12px]"
                style={{ color: "var(--p-muted)" }}
              >
                Issuer: {m.ssl_issuer ?? "Verified chain"} · Expires{" "}
                {new Date(m.ssl_expires_at).toLocaleDateString()} · Auto alerts
                at 30 / 14 / 7 / 1d
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Game Server Live Stats */}
      {isGame && Object.keys(latestMeta).length > 0 && (
        <section
          className="rounded-[8px] border p-5"
          style={{
            borderColor: "var(--st-up-line)",
            backgroundColor: "var(--st-up-bg)",
          }}
        >
          <div
            className="mb-3 flex items-center gap-2 text-[14px] font-medium"
            style={{ color: "var(--st-up)" }}
          >
            <Gamepad2 className="h-4 w-4" />
            <span>Live game server telemetry</span>
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <div
                className="text-[13px]"
                style={{ color: "var(--p-muted)" }}
              >
                Players online
              </div>
              <div className="mt-1 font-mono text-[20px] font-medium tabular-nums">
                {String(latestMeta.players_online ?? 0)} /{" "}
                {String(latestMeta.players_max ?? 0)}
              </div>
            </div>
            <div>
              <div
                className="text-[13px]"
                style={{ color: "var(--p-muted)" }}
              >
                Version / map
              </div>
              <div className="mt-1 truncate font-mono text-[15px] font-medium">
                {String(latestMeta.map ?? latestMeta.version ?? "—")}
              </div>
            </div>
            <div className="col-span-2">
              <div
                className="text-[13px]"
                style={{ color: "var(--p-muted)" }}
              >
                MOTD / hostname
              </div>
              <div className="mt-1 truncate text-[15px] font-medium">
                {String(
                  latestMeta.motd ??
                    latestMeta.hostname ??
                    latestMeta.name ??
                    "—",
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Unified KPI Strip with P50 / P90 / P95 / P99 */}
      <section className="pg-panel grid grid-cols-2 lg:grid-cols-5">
        <div
          className="border-b border-r p-5 lg:border-b-0"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div className="text-[13px]" style={{ color: "var(--p-muted)" }}>
            Uptime (24h)
          </div>
          <div className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
            {detail.uptime_24h != null
              ? `${detail.uptime_24h.toFixed(2)}%`
              : "—"}
          </div>
          <div
            className="mt-1.5 font-mono text-[12px]"
            style={{ color: "var(--p-muted)" }}
          >
            30d:{" "}
            {detail.uptime_30d != null
              ? `${detail.uptime_30d.toFixed(2)}%`
              : "—"}
          </div>
        </div>
        <div
          className="border-b p-5 lg:border-b-0 lg:border-r"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div className="text-[13px]" style={{ color: "var(--p-muted)" }}>
            P50 median (24h)
          </div>
          <div className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
            {detail.p50_latency_24h != null
              ? `${Math.round(detail.p50_latency_24h)} ms`
              : "—"}
          </div>
          <div
            className="mt-1.5 font-mono text-[12px]"
            style={{ color: "var(--p-muted)" }}
          >
            Avg:{" "}
            {detail.avg_latency_24h != null
              ? `${Math.round(detail.avg_latency_24h)} ms`
              : "—"}
          </div>
        </div>
        <div
          className="border-r p-5"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div className="text-[13px]" style={{ color: "var(--p-muted)" }}>
            P90 latency (24h)
          </div>
          <div className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
            {detail.p90_latency_24h != null
              ? `${Math.round(detail.p90_latency_24h)} ms`
              : "—"}
          </div>
        </div>
        <div
          className="border-r p-5"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div className="text-[13px]" style={{ color: "var(--p-muted)" }}>
            P95 latency (24h)
          </div>
          <div className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
            {detail.p95_latency_24h != null
              ? `${Math.round(detail.p95_latency_24h)} ms`
              : "—"}
          </div>
        </div>
        <div className="col-span-2 border-t p-5 lg:col-span-1 lg:border-t-0" style={{ borderColor: "var(--p-line)" }}>
          <div className="text-[13px]" style={{ color: "var(--p-muted)" }}>
            P99 tail (24h)
          </div>
          <div className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
            {detail.p99_latency_24h != null
              ? `${Math.round(detail.p99_latency_24h)} ms`
              : "—"}
          </div>
        </div>
      </section>

      {/* 90-day daily uptime bar */}
      <section className="pg-panel p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[16px] font-medium">
            Daily uptime history (up to 90 days)
          </h2>
          <span
            className="font-mono text-[13px]"
            style={{ color: "var(--p-muted)" }}
          >
            {detail.daily_bars.length} day
            {detail.daily_bars.length === 1 ? "" : "s"} recorded
          </span>
        </div>
        <div
          className="flex h-8 items-end gap-[2px]"
          role="img"
          aria-label={`Daily uptime history for ${m.name}`}
        >
          {detail.daily_bars.length === 0 ? (
            <span
              className="text-[14px]"
              style={{ color: "var(--p-muted)" }}
            >
              Waiting for first check results...
            </span>
          ) : (
            detail.daily_bars.map((b) => {
              const color =
                b.uptime_pct >= 99.5
                  ? "var(--st-up)"
                  : b.uptime_pct >= 95
                    ? "var(--st-warn)"
                    : "var(--st-down)";
              return (
                <div
                  key={b.day}
                  title={`${new Date(b.day).toLocaleDateString()} — ${b.uptime_pct.toFixed(2)}% (${b.total_checks} checks, avg ${Math.round(b.avg_latency_ms)} ms)`}
                  className="h-full flex-1 rounded-[2px] opacity-85 transition-opacity hover:opacity-100"
                  style={{ backgroundColor: color }}
                />
              );
            })
          )}
        </div>
      </section>

      {/* Latency / Percentiles / Phase Breakdown Chart */}
      <section className="pg-panel p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-medium">
              Response latency & phase telemetry (ms)
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-4 font-mono text-[12px]">
              {chartMode === "percentiles" ? (
                <>
                  <span className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: "#c6f19d" }}
                    />
                    P50
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: "#7ec8e3" }}
                    />
                    P90
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: "#f3c969" }}
                    />
                    P99
                  </span>
                </>
              ) : chartMode === "phases" ? (
                <>
                  <span className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: "#c6f19d" }}
                    />
                    DNS
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: "#f3c969" }}
                    />
                    TCP
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: "#f2726f" }}
                    />
                    TLS
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: "#7ec8e3" }}
                    />
                    TTFB
                  </span>
                </>
              ) : (
                <>
                  <span className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: "#c6f19d" }}
                    />
                    Total
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: "#7ec8e3" }}
                    />
                    TTFB
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: "#f3c969" }}
                    />
                    TCP
                  </span>
                </>
              )}
            </div>
          </div>

          <div
            className="flex rounded-[6px] border p-1"
            style={{ borderColor: "var(--p-line)" }}
          >
            {(
              [
                ["recent", "Recent"],
                ["percentiles", "P50 / P90 / P99"],
                ["phases", "DNS / TCP / TLS / TTFB"],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setChartMode(mode)}
                className="rounded-[4px] px-3 py-1.5 text-[12px] font-medium transition"
                style={{
                  backgroundColor:
                    chartMode === mode ? "var(--p-active)" : "transparent",
                  color:
                    chartMode === mode ? "var(--p-accent)" : "var(--p-muted)",
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="h-64 w-full">
          {chartMode === "recent" ? (
            chartData.length === 0 ? (
              <div
                className="flex h-full items-center justify-center text-[14px]"
                style={{ color: "var(--p-muted)" }}
              >
                No check points recorded yet.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={chartData}
                  margin={{ top: 8, right: 24, left: 0, bottom: 0 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="rgba(255,255,255,0.08)"
                  />
                  <XAxis
                    dataKey="time"
                    stroke="#9aa39a"
                    fontSize={12}
                    fontFamily="Geist Mono, monospace"
                  />
                  <YAxis
                    stroke="#9aa39a"
                    fontSize={12}
                    fontFamily="Geist Mono, monospace"
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#0f1f10",
                      borderColor: "rgba(255,255,255,0.22)",
                      borderRadius: "4px",
                      fontSize: "13px",
                      fontFamily: "Geist Mono, monospace",
                      color: "#ffffff",
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="total"
                    name="Total ms"
                    stroke="#c6f19d"
                    strokeWidth={2}
                    fill="#c6f19d"
                    fillOpacity={0.16}
                  />
                  <Area
                    type="monotone"
                    dataKey="ttfb"
                    name="TTFB ms"
                    stroke="#7ec8e3"
                    strokeWidth={1.5}
                    fill="#7ec8e3"
                    fillOpacity={0.1}
                  />
                  <Area
                    type="monotone"
                    dataKey="tcp"
                    name="TCP ms"
                    stroke="#f3c969"
                    strokeWidth={1.5}
                    fill="#f3c969"
                    fillOpacity={0.08}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )
          ) : bucketChartData.length === 0 ? (
            <div
              className="flex h-full items-center justify-center text-[14px]"
              style={{ color: "var(--p-muted)" }}
            >
              Waiting for 15-minute TimescaleDB buckets...
            </div>
          ) : chartMode === "percentiles" ? (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={bucketChartData}
                margin={{ top: 8, right: 24, left: 0, bottom: 0 }}
              >
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="rgba(255,255,255,0.08)"
                />
                <XAxis
                  dataKey="time"
                  stroke="#9aa39a"
                  fontSize={12}
                  fontFamily="Geist Mono, monospace"
                />
                <YAxis
                  stroke="#9aa39a"
                  fontSize={12}
                  fontFamily="Geist Mono, monospace"
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#0f1f10",
                    borderColor: "rgba(255,255,255,0.22)",
                    borderRadius: "4px",
                    fontSize: "13px",
                    fontFamily: "Geist Mono, monospace",
                    color: "#ffffff",
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="p99"
                  name="P99 ms"
                  stroke="#f3c969"
                  strokeWidth={1.5}
                  fill="#f3c969"
                  fillOpacity={0.08}
                />
                <Area
                  type="monotone"
                  dataKey="p90"
                  name="P90 ms"
                  stroke="#7ec8e3"
                  strokeWidth={1.5}
                  fill="#7ec8e3"
                  fillOpacity={0.12}
                />
                <Area
                  type="monotone"
                  dataKey="p50"
                  name="P50 ms"
                  stroke="#c6f19d"
                  strokeWidth={2}
                  fill="#c6f19d"
                  fillOpacity={0.18}
                />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={bucketChartData}
                margin={{ top: 8, right: 24, left: 0, bottom: 0 }}
              >
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="rgba(255,255,255,0.08)"
                />
                <XAxis
                  dataKey="time"
                  stroke="#9aa39a"
                  fontSize={12}
                  fontFamily="Geist Mono, monospace"
                />
                <YAxis
                  stroke="#9aa39a"
                  fontSize={12}
                  fontFamily="Geist Mono, monospace"
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#0f1f10",
                    borderColor: "rgba(255,255,255,0.22)",
                    borderRadius: "4px",
                    fontSize: "13px",
                    fontFamily: "Geist Mono, monospace",
                    color: "#ffffff",
                  }}
                />
                <Bar dataKey="dns" stackId="phase" name="DNS ms" fill="#c6f19d" />
                <Bar dataKey="tcp" stackId="phase" name="TCP ms" fill="#f3c969" />
                <Bar dataKey="tls" stackId="phase" name="TLS ms" fill="#f2726f" />
                <Bar dataKey="ttfb" stackId="phase" name="TTFB ms" fill="#7ec8e3" />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>

      {/* Per-Region Status & Latency Percentiles */}
      {detail.regions.length > 0 && (
        <section className="pg-panel overflow-hidden">
          <div
            className="border-b px-5 py-3.5"
            style={{ borderColor: "var(--p-line)" }}
          >
            <h2 className="text-[16px] font-medium">
              Regional probe states & 24h percentiles
            </h2>
          </div>
          <div className="divide-y" style={{ borderColor: "var(--p-line)" }}>
            {detail.regions.map((r) => {
              const rp = detail.region_percentiles.find(
                (x) => x.region === r.region,
              );
              return (
                <div
                  key={r.region}
                  className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <div>
                    <span className="font-mono text-[14px] font-medium">
                      {r.region}
                    </span>
                    {rp && (
                      <div
                        className="mt-0.5 font-mono text-[12px] tabular-nums"
                        style={{ color: "var(--p-muted)" }}
                      >
                        P50 {rp.p50_ms != null ? `${Math.round(rp.p50_ms)}ms` : "—"} · P90{" "}
                        {rp.p90_ms != null ? `${Math.round(rp.p90_ms)}ms` : "—"} · P95{" "}
                        {rp.p95_ms != null ? `${Math.round(rp.p95_ms)}ms` : "—"} · P99{" "}
                        {rp.p99_ms != null ? `${Math.round(rp.p99_ms)}ms` : "—"}
                        {rp.uptime_24h != null
                          ? ` · ${rp.uptime_24h.toFixed(2)}% up`
                          : ""}
                      </div>
                    )}
                    {r.last_error && (
                      <div
                        className="mt-0.5 text-[13px]"
                        style={{ color: "var(--st-down)" }}
                      >
                        {r.last_error}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-4 font-mono text-[13px] tabular-nums">
                    <span>
                      {r.last_latency_ms != null
                        ? `${Math.round(r.last_latency_ms)} ms`
                        : "—"}
                    </span>
                    <span style={{ color: "var(--p-muted)" }}>
                      {new Date(r.last_checked_at).toLocaleTimeString()}
                    </span>
                    <StatusBadge status={r.status} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Recent Check Log */}
      <section className="pg-panel overflow-hidden">
        <div
          className="border-b px-5 py-3.5"
          style={{ borderColor: "var(--p-line)" }}
        >
          <h2 className="text-[16px] font-medium">Recent checks</h2>
        </div>
        <div
          className="max-h-96 divide-y overflow-y-auto"
          style={{ borderColor: "var(--p-line)" }}
        >
          {detail.recent_checks.map((c) => {
            const st = c.status === 1 ? "up" : c.status === 2 ? "degraded" : "down";
            return (
              <div
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-[13px]"
                style={{ borderColor: "var(--p-line)" }}
              >
                <div className="flex flex-wrap items-center gap-3">
                  <StatusBadge status={st} />
                  <span className="font-mono">{c.region}</span>
                  {c.status_code != null && (
                    <span className="pg-chip">HTTP {c.status_code}</span>
                  )}
                  {c.error && (
                    <span style={{ color: "var(--st-down)" }}>{c.error}</span>
                  )}
                </div>
                <div
                  className="flex items-center gap-4 font-mono tabular-nums"
                  style={{ color: "var(--p-muted)" }}
                >
                  <span style={{ color: "var(--p-ink)" }}>
                    {c.latency_ms.toFixed(1)} ms
                  </span>
                  <span>{new Date(c.checked_at).toLocaleString()}</span>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

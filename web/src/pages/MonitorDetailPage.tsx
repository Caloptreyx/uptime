import {
  ArrowLeft,
  Check,
  Copy,
  Gamepad2,
  Pause,
  Play,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { StatusBadge } from "../components/StatusBadge";
import { type MonitorDetail, api } from "../lib/api";
import { getMonitorTypeMeta } from "../lib/monitor-types";

export function MonitorDetailPage({ liveTick }: { liveTick: number }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [detail, setDetail] = useState<MonitorDetail | null>(null);
  const [copied, setCopied] = useState(false);

  const load = () => {
    if (!id) return;
    api<MonitorDetail>(`/api/v1/monitors/${id}?limit=80`)
      .then(setDetail)
      .catch(() => {});
  };

  useEffect(load, [id, liveTick]);

  if (!detail) {
    return <div className="p-8 text-sm text-slate-400">Loading monitor...</div>;
  }

  const m = detail.monitor;
  const meta = getMonitorTypeMeta(m.monitor_type);
  const latestMeta =
    detail.regions[0]?.last_metadata ?? detail.recent_checks[0]?.metadata ?? {};

  const chartData = [...detail.recent_checks]
    .reverse()
    .map((c) => ({
      time: new Date(c.checked_at).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
      total: Number(c.latency_ms.toFixed(1)),
      dns: c.dns_ms != null ? Number(c.dns_ms.toFixed(1)) : 0,
      tcp: c.tcp_ms != null ? Number(c.tcp_ms.toFixed(1)) : 0,
      ttfb: c.ttfb_ms != null ? Number(c.ttfb_ms.toFixed(1)) : 0,
    }));

  const isGame = [
    "minecraft_java",
    "minecraft_bedrock",
    "source_a2s",
    "fivem",
  ].includes(m.monitor_type);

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
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link
            to="/monitors"
            className="rounded-lg border border-slate-800 bg-slate-900 p-2 text-slate-400 hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold text-white">{m.name}</h1>
              <span
                className={`rounded border px-2 py-0.5 text-xs font-medium ${meta.badgeColor}`}
              >
                {meta.label}
              </span>
              <StatusBadge status={m.status} paused={m.paused} />
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Interval {m.interval_secs}s · Timeout {m.timeout_ms}ms · Quorum{" "}
              {m.quorum_min_regions} region(s) · Confirm {m.confirm_failures} failure(s)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {m.monitor_type !== "heartbeat" && (
            <button
              type="button"
              onClick={handleTrigger}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-emerald-500/50 hover:text-emerald-300"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Check Now
            </button>
          )}
          <button
            type="button"
            onClick={handleTogglePause}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            {m.paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            {m.paused ? "Resume" : "Pause"}
          </button>
          <button
            type="button"
            onClick={handleDelete}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
          >
            <Trash2 className="h-3.5 w-3.5" /> Delete
          </button>
        </div>
      </div>

      {/* Heartbeat Copy Widget */}
      {detail.heartbeat_url && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-4">
          <div className="text-xs font-semibold text-rose-300">
            Heartbeat Push Endpoint (ping from cron / systemd / CI)
          </div>
          <div className="mt-2 flex items-center gap-2">
            <code className="flex-1 overflow-x-auto rounded-lg bg-slate-950 px-3 py-2 font-mono text-xs text-emerald-300">
              curl -fsS -m 10 {detail.heartbeat_url}
            </code>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(`curl -fsS -m 10 ${detail.heartbeat_url}`);
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              }}
              className="rounded-lg border border-slate-700 bg-slate-900 p-2 text-slate-300 hover:text-white"
            >
              {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
            </button>
          </div>
        </div>
      )}

      {/* Game Server Live Stats Card */}
      {isGame && Object.keys(latestMeta).length > 0 && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-5">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-emerald-300">
            <Gamepad2 className="h-4 w-4" />
            Live Game Server Telemetry
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <div className="text-[11px] text-slate-400">Players</div>
              <div className="text-lg font-bold text-white">
                {String(latestMeta.players_online ?? 0)} /{" "}
                {String(latestMeta.players_max ?? 0)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">Version / Map</div>
              <div className="truncate text-sm font-semibold text-white">
                {String(latestMeta.map ?? latestMeta.version ?? "—")}
              </div>
            </div>
            <div className="col-span-2">
              <div className="text-[11px] text-slate-400">MOTD / Hostname</div>
              <div className="truncate text-sm font-medium text-slate-200">
                {String(
                  latestMeta.motd ?? latestMeta.hostname ?? latestMeta.name ?? "—",
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* KPI Row */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <div className="text-xs text-slate-400">Uptime (24h)</div>
          <div className="mt-1 text-2xl font-bold text-white">
            {detail.uptime_24h != null ? `${detail.uptime_24h.toFixed(2)}%` : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <div className="text-xs text-slate-400">Uptime (30d)</div>
          <div className="mt-1 text-2xl font-bold text-white">
            {detail.uptime_30d != null ? `${detail.uptime_30d.toFixed(2)}%` : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <div className="text-xs text-slate-400">Avg Latency (24h)</div>
          <div className="mt-1 text-2xl font-bold text-white">
            {detail.avg_latency_24h != null
              ? `${Math.round(detail.avg_latency_24h)} ms`
              : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <div className="text-xs text-slate-400">P95 Latency (24h)</div>
          <div className="mt-1 text-2xl font-bold text-white">
            {detail.p95_latency_24h != null
              ? `${Math.round(detail.p95_latency_24h)} ms`
              : "—"}
          </div>
        </div>
      </div>

      {/* 90-day daily uptime bar */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-5">
        <div className="mb-3 flex items-center justify-between text-xs text-slate-400">
          <span className="font-semibold text-white">Daily Uptime History (up to 90d)</span>
          <span>{detail.daily_bars.length} day(s) recorded</span>
        </div>
        <div className="flex h-8 items-end gap-1">
          {detail.daily_bars.length === 0 ? (
            <span className="text-xs text-slate-500">Waiting for first checks...</span>
          ) : (
            detail.daily_bars.map((b) => {
              const color =
                b.uptime_pct >= 99.5
                  ? "bg-emerald-500"
                  : b.uptime_pct >= 95
                    ? "bg-amber-400"
                    : "bg-rose-500";
              return (
                <div
                  key={b.day}
                  title={`${new Date(b.day).toLocaleDateString()} — ${b.uptime_pct.toFixed(2)}% (${b.total_checks} checks, avg ${Math.round(b.avg_latency_ms)}ms)`}
                  className={`h-full flex-1 rounded-sm ${color} opacity-85 transition hover:opacity-100`}
                />
              );
            })
          )}
        </div>
      </div>

      {/* Latency Breakdown Chart */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-5">
        <div className="mb-4 text-sm font-semibold text-white">
          Response Latency & Phase Breakdown (ms)
        </div>
        <div className="h-64 w-full">
          {chartData.length === 0 ? (
            <div className="flex h-full items-center justify-center text-xs text-slate-500">
              No check points recorded yet.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="time" stroke="#64748b" fontSize={11} />
                <YAxis stroke="#64748b" fontSize={11} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#0f172a",
                    borderColor: "#334155",
                    fontSize: "12px",
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="total"
                  name="Total ms"
                  stroke="#10b981"
                  fill="#10b981"
                  fillOpacity={0.18}
                />
                <Area
                  type="monotone"
                  dataKey="ttfb"
                  name="TTFB ms"
                  stroke="#38bdf8"
                  fill="#38bdf8"
                  fillOpacity={0.12}
                />
                <Area
                  type="monotone"
                  dataKey="tcp"
                  name="TCP ms"
                  stroke="#a78bfa"
                  fill="#a78bfa"
                  fillOpacity={0.1}
                />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      {/* Per-Region Status */}
      {detail.regions.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/40">
          <div className="border-b border-slate-800 px-5 py-3.5 text-sm font-semibold text-white">
            Regional Probe States
          </div>
          <div className="divide-y divide-slate-800/80">
            {detail.regions.map((r) => (
              <div
                key={r.region}
                className="flex flex-wrap items-center justify-between gap-4 px-5 py-3 text-sm"
              >
                <div>
                  <span className="font-mono font-semibold text-white">{r.region}</span>
                  {r.last_error && (
                    <div className="text-xs text-rose-400">{r.last_error}</div>
                  )}
                </div>
                <div className="flex items-center gap-4 text-xs text-slate-400">
                  <span>
                    {r.last_latency_ms != null
                      ? `${Math.round(r.last_latency_ms)} ms`
                      : "—"}
                  </span>
                  <span>{new Date(r.last_checked_at).toLocaleTimeString()}</span>
                  <StatusBadge status={r.status} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Recent Check Log */}
      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/40">
        <div className="border-b border-slate-800 px-5 py-3.5 text-sm font-semibold text-white">
          Recent Checks
        </div>
        <div className="max-h-96 overflow-y-auto divide-y divide-slate-800/70">
          {detail.recent_checks.map((c) => {
            const st = c.status === 1 ? "up" : c.status === 2 ? "degraded" : "down";
            return (
              <div
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5 text-xs"
              >
                <div className="flex items-center gap-3">
                  <StatusBadge status={st} />
                  <span className="font-mono text-slate-300">{c.region}</span>
                  {c.status_code != null && (
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-slate-300">
                      HTTP {c.status_code}
                    </span>
                  )}
                  {c.error && <span className="text-rose-400">{c.error}</span>}
                </div>
                <div className="flex items-center gap-4 text-slate-400">
                  <span>{c.latency_ms.toFixed(1)} ms</span>
                  <span>{new Date(c.checked_at).toLocaleString()}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

import { type ReactNode, useState } from "react";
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
import { Section } from "../../components/PageHeader";
import { StatusGlyph, StatusText } from "../../components/StatusBadge";
import type { HistorySlot, MonitorDetail } from "../../lib/api";
import { formatCount, formatMs, zoneName } from "../../lib/format";
import { PHASES } from "./shared";

type ChartMode = "recent" | "percentiles" | "phases";

const CHART_TABS = [
  ["percentiles", "24 hours"],
  ["phases", "By phase"],
  ["recent", "Latest checks"],
] as const;

const BUCKET_MS = 15 * 60_000;

const hhmm = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dayLabel = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const stamp = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZoneName: "short",
});

const round1 = (v: number | null | undefined) => (v != null ? Math.round(v * 10) / 10 : null);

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
  tick: { fill: "var(--p-muted)", fontSize: 14 },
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
  width: 48,
  domain: [0, "auto"] as [number, string],
  allowDecimals: false,
  tickFormatter: (v: number) => formatCount(v),
} as const;

interface ChartRow {
  ts: number;
  [key: string]: number | [number, number] | string | boolean | null | undefined;
}

/** Response time as percentiles over 24 hours, by request phase, or one mark per recent check. */
export function ResponseChart({
  detail: d,
  history,
  historyStart,
}: {
  detail: MonitorDetail;
  history: Array<HistorySlot | null> | undefined;
  historyStart: string | null;
}) {
  const [picked, setMode] = useState<ChartMode | null>(null);
  const mode: ChartMode = picked ?? (d.latency_buckets.length > 0 ? "percentiles" : "recent");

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
    <Section
      id="latency-heading"
      title="Response time"
      aside={
        <div className="pg-segmented" role="tablist" aria-label="Response time view">
          {CHART_TABS.map(([key, label], i) => (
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
                const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                if (!step) return;
                e.preventDefault();
                const next = CHART_TABS[(i + step + CHART_TABS.length) % CHART_TABS.length][0];
                setMode(next);
                document.getElementById(`latency-tab-${next}`)?.focus();
              }}
              className="pg-segmented__item"
            >
              {label}
            </button>
          ))}
        </div>
      }
    >
      <div className="pg-panel pb-3 pt-4">
        <ul className="mon-legend px-5 pb-1" aria-label="Legend">
          {legend.map(([label, swatch]) => (
            <li key={label}>
              {swatch}
              {label}
            </li>
          ))}
          <li className="ml-auto">ms, times in {zoneName()}</li>
        </ul>
      <div
        id="latency-panel"
        role="tabpanel"
        aria-labelledby={`latency-tab-${mode}`}
        className="h-[230px] px-1 sm:h-[300px] sm:px-3"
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
                strokeWidth={1.75}
                strokeDasharray="5 4"
                dot={false}
                isAnimationActive={false}
              />
              <Line
                type="monotone"
                dataKey="p50"
                name="p50"
                stroke="var(--mon-s-main)"
                strokeWidth={2.5}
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
      </div>
    </Section>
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

/** One mark per check: a dot, or a square in the down colour for a failed check. */
function CheckDot(props: { cx?: number; cy?: number; index?: number; payload?: ChartRow }) {
  const { cx, cy, payload, index } = props;
  if (cx == null || cy == null || !payload || payload.total == null) return <g key={`d${index}`} />;
  if (payload.failed) {
    return (
      <path
        key={`d${index}`}
        d={`M${cx - 5} ${cy - 5}h10v10h-10Z`}
        fill="var(--st-down)"
        stroke="var(--p-surface)"
        strokeWidth={1}
      />
    );
  }
  return <circle key={`d${index}`} cx={cx} cy={cy} r={3.2} fill="var(--mon-s-main)" />;
}

function ChartTooltip({ active, payload, label }: TooltipProps<number | number[], string>) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload as ChartRow | undefined;
  const entries = payload.filter((p) => p.value != null);
  if (entries.length === 0) return null;
  return (
    <div className="mon-tooltip">
      <p className="pg-num font-semibold">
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
            <span className="flex items-center gap-2">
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
    <p className="pg-muted flex h-full items-center justify-center px-4 text-center">{children}</p>
  );
}


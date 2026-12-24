import { type KeyboardEvent as ReactKeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { StatusGlyph, type UiState } from "./StatusBadge";
import type { DailyUptimeBar } from "../lib/api";
import { formatCount, formatMs, plural } from "../lib/format";
import "../styles/days.css";

type DayBucket = "up" | "warn" | "down" | "none";

/** Status pages mark a day below 99.5% and 95%; the dashboard is stricter, at 99.9% and 99%. */
function dayBucket(b: DailyUptimeBar, detailed: boolean): DayBucket {
  if (b.total_checks === 0) return "none";
  if (b.uptime_pct >= (detailed ? 99.9 : 99.5)) return "up";
  if (b.uptime_pct >= (detailed ? 99 : 95)) return "warn";
  return "down";
}

const BUCKET_STATE: Record<DayBucket, UiState> = {
  up: "up",
  warn: "degraded",
  down: "down",
  none: "pending",
};

const BUCKET_WORD: Record<DayBucket, string> = {
  up: "Up",
  warn: "Degraded",
  down: "Outage",
  none: "No data",
};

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

function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Smallest day mark, in px. Narrow screens show the most recent days instead of squeezing. */
const MIN_STRIP_PX = 2.2;
const MIN_CELL_PX = 7;
const CELL_GAP = 3;
const MAX_CELL_PX = 15;

/**
 * Daily uptime history. `strip` draws one mark per day in the page's bar style (bars, ribbon,
 * blocks); `calendar` draws a grid of days (3 rows of 30 for 90 days). A day's shape carries its
 * state as well as its colour (`.ps-day` in days.css). One focusable element per
 * component: arrow keys walk the days, hover shows the same detail.
 */
export function UptimeBars({
  bars,
  barStyle,
  barDays,
  precision,
  label,
  height = 24,
  variant = "strip",
  axis = false,
  detailed = false,
}: {
  bars: DailyUptimeBar[];
  barStyle: string;
  barDays: number;
  precision: number;
  label: string;
  height?: number;
  variant?: "strip" | "calendar";
  axis?: boolean;
  /** For the dashboard: stricter day marks, and failures and response time in the tip. */
  detailed?: boolean;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);

  const style = barStyle === "signal" || barStyle === "blocks" ? barStyle : "bars";
  const calendar = variant === "calendar";

  // Calendar: rows of up to 30 days; strip: one row.
  const rows = calendar ? Math.min(3, Math.max(1, Math.ceil(Math.min(bars.length, barDays) / 30))) : 1;
  let shown = bars;
  let cols = bars.length;
  let cell = 0;
  if (calendar) {
    const fitCols = width > 0 ? Math.max(5, Math.floor((width + CELL_GAP) / (MIN_CELL_PX + CELL_GAP))) : 30;
    cols = Math.min(Math.ceil(bars.length / rows), fitCols);
    if (bars.length > cols * rows) shown = bars.slice(bars.length - cols * rows);
    cell =
      width > 0
        ? Math.max(MIN_CELL_PX, Math.min(MAX_CELL_PX, Math.floor((width - CELL_GAP * (cols - 1)) / cols)))
        : MAX_CELL_PX;
  } else {
    // Wide gaps only when every day still fits at the minimum width; else 1px gaps.
    const gap = style === "bars" && (width === 0 || bars.length * (MIN_STRIP_PX + 2) - 2 <= width) ? 2 : 1;
    const fit = width > 0 ? Math.max(7, Math.floor((width + gap) / (MIN_STRIP_PX + gap))) : bars.length;
    if (bars.length > fit) shown = bars.slice(bars.length - fit);
    cols = shown.length;
  }
  const n = shown.length;
  const days = n === bars.length ? Math.min(bars.length, barDays) : n;

  let checks = 0;
  let upChecks = 0;
  let outageDays = 0;
  let degradedDays = 0;
  for (const b of shown) {
    checks += b.total_checks;
    upChecks += b.up_checks;
    const k = dayBucket(b, detailed);
    if (k === "down") outageDays += 1;
    else if (k === "warn") degradedDays += 1;
  }
  const rangePct = checks > 0 ? (upChecks / checks) * 100 : null;
  const ariaLabel =
    n === 0
      ? `${label}: no uptime history yet`
      : `${label}, last ${plural(days, "day")}: ${
          rangePct != null ? `${rangePct.toFixed(precision)}% uptime` : "no data"
        }, ${plural(outageDays, "day")} with outages, ${plural(degradedDays, "day")} degraded. Use the arrow keys to read each day.`;

  const activeBar = active != null && active < n ? shown[active] : null;

  const onMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>("[data-day]");
    let idx: number | null = null;
    if (target) idx = Number(target.dataset.day);
    else if (!calendar) {
      const r = e.currentTarget.getBoundingClientRect();
      idx = Math.floor(((e.clientX - r.left) / r.width) * n);
    }
    if (idx == null || Number.isNaN(idx)) return;
    setKeyboard(false);
    setActive(Math.min(n - 1, Math.max(0, idx)));
  };

  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (n === 0) return;
    const cur = active ?? n - 1;
    let next: number | null = null;
    if (e.key === "ArrowLeft") next = Math.max(0, cur - 1);
    else if (e.key === "ArrowRight") next = Math.min(n - 1, cur + 1);
    else if (calendar && e.key === "ArrowUp") next = cur - cols >= 0 ? cur - cols : cur;
    else if (calendar && e.key === "ArrowDown") next = cur + cols < n ? cur + cols : cur;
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

  // Tooltip anchor: the active day's column (and row on the calendar).
  const col = active != null ? (calendar ? active % cols : active) : 0;
  const row = active != null && calendar ? Math.floor(active / cols) : 0;
  const leftPct = active != null && cols > 0 ? ((col + 0.5) / cols) * 100 : 0;
  const gridWidth = calendar ? cols * cell + (cols - 1) * CELL_GAP : 0;
  const tipLeft = calendar ? `${col * (cell + CELL_GAP) + cell / 2}px` : `${leftPct}%`;
  const tipShift = calendar ? (gridWidth > 0 ? ((col * (cell + CELL_GAP) + cell / 2) / gridWidth) * 100 : 50) : leftPct;

  return (
    <div className="min-w-0">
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
          className="ps-bars"
          data-style={calendar ? "calendar" : style}
          style={
            calendar
              ? {
                  gridTemplateColumns: `repeat(${cols}, ${cell}px)`,
                  gridAutoRows: cell,
                  gap: CELL_GAP,
                  width: n > 0 ? gridWidth : "100%",
                }
              : { gap: style === "signal" ? 0 : style === "bars" && n * (MIN_STRIP_PX + 2) - 2 <= width ? 2 : 1, height }
          }
        >
          {shown.map((b, i) => (
            <span
              key={b.day}
              data-day={i}
              data-bucket={dayBucket(b, detailed)}
              className="ps-day"
              data-active={i === active ? "" : undefined}
            />
          ))}
        </div>

        {activeBar && (
          <div
            aria-hidden="true"
            className="ps-tip"
            style={{
              left: tipLeft,
              transform: `translateX(-${tipShift}%)`,
              bottom: calendar ? `calc(100% - ${row * (cell + CELL_GAP)}px + 8px)` : "calc(100% + 8px)",
            }}
          >
            <div className="font-semibold">{formatBarDay(activeBar.day)}</div>
            {activeBar.total_checks === 0 ? (
              <div className="pg-muted">No checks on this day</div>
            ) : (
              <div className="pg-num flex items-center gap-2">
                <StatusGlyph state={BUCKET_STATE[dayBucket(activeBar, detailed)]} />
                {BUCKET_WORD[dayBucket(activeBar, detailed)]}, {activeBar.uptime_pct.toFixed(precision)}% of{" "}
                {plural(activeBar.total_checks, "check")}
              </div>
            )}
            {detailed && activeBar.total_checks > 0 && (
              <div className="pg-num">
                {formatCount(activeBar.down_checks)} failed, {formatMs(activeBar.avg_latency_ms)} on average
              </div>
            )}
          </div>
        )}
        <span className="sr-only" aria-live="polite">
          {keyboard && activeBar
            ? `${formatBarDay(activeBar.day)}: ${
                activeBar.total_checks === 0 ? "no data" : `${activeBar.uptime_pct.toFixed(precision)}% uptime`
              }`
            : ""}
        </span>
      </div>

      {axis && n > 0 && (
        <div
          className="pg-muted pg-num mt-2 flex justify-between text-[14px]"
          style={{ width: calendar ? gridWidth : undefined }}
          aria-hidden="true"
        >
          <span>{days} days ago</span>
          <span>Today</span>
        </div>
      )}
    </div>
  );
}

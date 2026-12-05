import type { HistorySlot } from "../lib/api";

export type TickState = "up" | "degraded" | "down" | "maintenance" | "empty";

/** The worst state seen in a slot: one failed check marks the whole hour or day. */
export function tickState(slot: HistorySlot | null | undefined): TickState {
  if (!slot || slot.total === 0) return "empty";
  if (slot.down > 0) return "down";
  if (slot.degraded > 0) return "degraded";
  if (slot.maintenance > 0 && slot.up === 0) return "maintenance";
  return "up";
}

function summary(slots: Array<HistorySlot | null>, unit: string): string {
  const count = { up: 0, degraded: 0, down: 0, maintenance: 0, empty: 0 };
  for (const s of slots) count[tickState(s)] += 1;
  const parts = [
    count.down && `${count.down} with failures`,
    count.degraded && `${count.degraded} degraded`,
    count.maintenance && `${count.maintenance} in maintenance`,
    count.up && `${count.up} up`,
    count.empty && `${count.empty} without checks`,
  ].filter(Boolean);
  return `Last ${slots.length} ${unit}: ${parts.join(", ")}`;
}

interface TickStripProps {
  slots: Array<HistorySlot | null> | undefined;
  /** "hours" or "days", for the accessible summary. */
  unit?: string;
  /** Scale tick height by mean latency (a sparkline in the same strip). */
  latency?: boolean;
  height?: number;
  className?: string;
}

/** A row of ticks, oldest first, coloured by state; one `role="img"` summary for screen readers. */
export function TickStrip({ slots, unit = "hours", latency, height = 16, className }: TickStripProps) {
  if (!slots || slots.length === 0) {
    return <div className={`pg-strip ${className ?? ""}`} style={{ height }} aria-hidden="true" />;
  }
  const max = latency ? Math.max(1, ...slots.map((s) => s?.avg_ms ?? 0)) : 1;
  return (
    <div
      className={`pg-strip ${className ?? ""}`}
      style={{ height }}
      role="img"
      aria-label={summary(slots, unit)}
    >
      {slots.map((slot, i) => {
        const state = tickState(slot);
        const h =
          latency && state === "up" && slot?.avg_ms != null
            ? `${Math.round(35 + (slot.avg_ms / max) * 65)}%`
            : "100%";
        return (
          <span key={i} className="pg-strip__tick" data-state={state === "empty" ? undefined : state} style={{ height: h }} />
        );
      })}
    </div>
  );
}

import type { HistorySlot } from "../lib/api";
import { StatusGlyph, type UiState } from "./StatusBadge";

export type SlotState = "up" | "degraded" | "down" | "maintenance" | "empty";

/** The worst state seen in a slot: one failed check marks the whole hour or day. */
export function slotState(slot: HistorySlot | null | undefined): SlotState {
  if (!slot || slot.total === 0) return "empty";
  if (slot.down > 0) return "down";
  if (slot.degraded > 0) return "degraded";
  if (slot.maintenance > 0 && slot.up === 0) return "maintenance";
  return "up";
}

const PHRASE: Record<SlotState, string> = {
  down: "with failures",
  degraded: "degraded",
  maintenance: "in maintenance",
  up: "up",
  empty: "without checks",
};

interface RouteLineProps {
  states: SlotState[] | undefined;
  /** "hours" or "days", for the accessible summary. */
  unit?: string;
  /** The state now, drawn as the stop at the right end. */
  end?: UiState;
  height?: number;
}

/**
 * History as one track, oldest on the left. Neighbouring slots in the same state merge into one
 * run; the run's shape carries the state (thin track, hatched, full block, hollow, or no track
 * where nothing was checked). One `role="img"` summary for screen readers.
 */
export function RouteLine({ states, unit = "hours", end, height = 20 }: RouteLineProps) {
  const style = { "--route-h": `${height}px` } as React.CSSProperties;
  if (!states) return <div className="pg-route" style={style} aria-hidden="true" />;
  const runs: Array<{ state: SlotState; n: number }> = [];
  const count: Record<SlotState, number> = { down: 0, degraded: 0, maintenance: 0, up: 0, empty: 0 };
  for (const state of states) {
    count[state] += 1;
    const last = runs[runs.length - 1];
    if (last?.state === state) last.n += 1;
    else runs.push({ state, n: 1 });
  }
  const summary = (Object.keys(count) as SlotState[])
    .filter((s) => count[s] > 0)
    .map((s) => `${count[s]} ${PHRASE[s]}`)
    .join(", ");
  return (
    <div className="pg-route" style={style} role="img" aria-label={`Last ${states.length} ${unit}: ${summary}`}>
      {runs.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: runs have no identity beyond their place
        <span key={i} className="pg-route__run" data-state={r.state} style={{ flex: `${r.n} 1 0` }} />
      ))}
      {end && (
        <b className="pg-route__end">
          <StatusGlyph state={end} size={8} />
        </b>
      )}
    </div>
  );
}
